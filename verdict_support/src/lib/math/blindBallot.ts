// Double-blind anonymised ballots.
//
// A judge should score the speech in front of them, not the school tie or the
// 7-0 record. Every round therefore projects the entry list into salted
// aliases: debaters become `Debater-A1`, teams become `Prop-7X`, and the only
// public object is a card carrying those aliases. The mapping back to real
// names is sealed with a keystream derived from the round secret, and the
// commitment is a SHA-256 of salt + plaintext, so tampering is detectable and
// the mapping cannot be opened before every ballot is locked.
//
// This is a client-side privacy seal, not a replacement for the server-side
// motion vault: the secret never leaves the organiser's device, aliases are
// deterministic per (secret, round) for offline reproducibility, and unmasking
// is refused until the round is locked.

import { hexToBytes, sha256Hex, utf8Bytes, utf8Decode } from './sha256';

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITS = '23456789';

export type BlindTeamInput = { id: string; name?: string; side?: 'prop' | 'opp' | 'neutral'; members?: string[] };

export type BlindParticipantInput = {
  id: string;
  name: string;
  school?: string;
  wins?: number;
  losses?: number;
  teamId?: string;
  role?: string;
};

export type BlindRoundInput = {
  roundId: string;
  /** Organiser secret; never serialised into the public round. */
  secret: string;
  participants: BlindParticipantInput[];
  teams?: BlindTeamInput[];
};

export type BlindCard = { ref: string; alias: string; teamAlias: string | null; role: string };

export type BlindTeamCard = { ref: string; alias: string; side: 'prop' | 'opp' | 'neutral' };

export type BlindBallot = {
  id: string;
  judge: string;
  /** Speaker aliases, best first. */
  rankings: string[];
  speakerPoints: Record<string, number>;
  rubric: Record<string, number>;
  commitment: string;
  submittedAt: string;
};

export type BlindRound = {
  roundId: string;
  version: 1;
  /** SHA-256(salt | 'commit' | plaintext mapping). */
  commitment: string;
  /** Mapping XORed with a SHA-256 keystream, hex encoded. */
  sealed: string;
  cards: BlindCard[];
  teamCards: BlindTeamCard[];
  locked: boolean;
  lockedAt: string | null;
  ballots: BlindBallot[];
};

export type UnmaskedRound = {
  roundId: string;
  revealedAt: string;
  participants: (BlindParticipantInput & { ref: string; alias: string; teamAlias: string | null })[];
  teams: (BlindTeamInput & { ref: string; alias: string; side: 'prop' | 'opp' | 'neutral' })[];
  ballotCommitments: string[];
};

export type BlindBallotInput = {
  judge: string;
  rankings: string[];
  speakerPoints?: Record<string, number>;
  rubric?: Record<string, number>;
  id?: string;
};

const clampText = (value: unknown, max = 120): string => String(value ?? '').trim().slice(0, max);

function roundSalt(secret: string, roundId: string): string {
  return sha256Hex(`verdict-blind-v1|${secret}|${roundId}`);
}

function bytesOf(text: string): number[] {
  return hexToBytes(sha256Hex(text));
}

/** Deterministic unique alias from a salted digest and a used-set. */
function makeAlias(kind: 'speaker' | 'team', label: string, digest: number[], used: Set<string>): string {
  for (let attempt = 0; attempt < 512; attempt += 1) {
    const letter = LETTERS[(digest[0] + attempt * 7) % LETTERS.length];
    const digit = DIGITS[(digest[1] + attempt * 3) % DIGITS.length];
    const candidate = kind === 'speaker' ? `Debater-${letter}${digit}` : `${label}-${digit}${letter}`;
    if (!used.has(candidate)) { used.add(candidate); return candidate; }
  }
  // Exhausting the two-symbol space is impossible for a debate room, but stay total.
  const fallback = `${kind === 'speaker' ? 'Debater' : label}-${used.size.toString(36).toUpperCase()}`;
  used.add(fallback);
  return fallback;
}

function keystream(salt: string, length: number): number[] {
  const stream: number[] = [];
  for (let counter = 0; stream.length < length; counter += 1) {
    stream.push(...hexToBytes(sha256Hex(`${salt}|stream|${counter}`)));
  }
  return stream.slice(0, length);
}

function sealMapping(secret: string, roundId: string, plaintext: string): { commitment: string; sealed: string } {
  const salt = roundSalt(secret, roundId);
  const bytes = utf8Bytes(plaintext);
  const stream = keystream(salt, bytes.length);
  return {
    commitment: sha256Hex(`${salt}|commit|${plaintext}`),
    sealed: bytes.map((value, index) => (value ^ stream[index]).toString(16).padStart(2, '0')).join(''),
  };
}

function openMapping(secret: string, roundId: string, sealed: string, commitment: string): string {
  const salt = roundSalt(secret, roundId);
  const bytes = hexToBytes(sealed);
  const stream = keystream(salt, bytes.length);
  let plaintext = '';
  try {
    plaintext = utf8Decode(bytes.map((value, index) => value ^ stream[index]));
  } catch {
    throw new Error('The round secret does not match the sealed blind mapping.');
  }
  // The XOR keystream produces Latin-1 code units; the mapping is ASCII JSON.
  if (sha256Hex(`${salt}|commit|${plaintext}`) !== commitment) {
    throw new Error('The round secret does not match the sealed blind mapping.');
  }
  return plaintext;
}

function sideLabel(side: BlindTeamInput['side']): 'Prop' | 'Opp' | 'Team' {
  return side === 'prop' ? 'Prop' : side === 'opp' ? 'Opp' : 'Team';
}

function normalizeSide(side: BlindTeamInput['side']): 'prop' | 'opp' | 'neutral' {
  return side === 'prop' || side === 'opp' ? side : 'neutral';
}

/**
 * Build the public blind round. Real names, schools and records are written
 * only into the sealed mapping; `cards` carries aliases and roles.
 */
export function createBlindRound(input: BlindRoundInput): BlindRound {
  const roundId = clampText(input?.roundId, 80);
  const secret = String(input?.secret ?? '');
  if (!roundId) throw new Error('A blind round needs a round id.');
  if (secret.length < 8) throw new Error('A blind round needs a secret of at least 8 characters.');
  const salt = roundSalt(secret, roundId);
  const usedSpeakers = new Set<string>();
  const usedTeams = new Set<string>();

  const teams = (Array.isArray(input.teams) ? input.teams : []).slice(0, 32).map(team => {
    const id = clampText(team?.id, 80) || `team-${usedTeams.size + 1}`;
    const side = normalizeSide(team?.side);
    const digest = bytesOf(`${salt}|team|${id}`);
    const alias = makeAlias('team', sideLabel(team?.side), digest, usedTeams);
    return { id, name: clampText(team?.name, 80), side, ref: sha256Hex(`${salt}|team-ref|${id}`).slice(0, 12), alias };
  });
  const teamById = new Map(teams.map(team => [team.id, team]));

  const participants = (Array.isArray(input.participants) ? input.participants : []).slice(0, 100)
    .map((participant, index) => {
      const id = clampText(participant?.id, 80) || `participant-${index + 1}`;
      const digest = bytesOf(`${salt}|speaker|${id}`);
      const alias = makeAlias('speaker', 'Debater', digest, usedSpeakers);
      const team = participant?.teamId ? teamById.get(String(participant.teamId)) : undefined;
      return {
        id,
        name: clampText(participant?.name),
        school: clampText(participant?.school),
        wins: Number.isFinite(Number(participant?.wins)) ? Number(participant.wins) : 0,
        losses: Number.isFinite(Number(participant?.losses)) ? Number(participant.losses) : 0,
        teamId: team?.id,
        role: clampText(participant?.role, 40),
        ref: sha256Hex(`${salt}|speaker-ref|${id}`).slice(0, 12),
        alias,
        teamAlias: team?.alias ?? null,
      };
    });

  const mapping = {
    participants: participants.map(({ ref, id, name, school, wins, losses, teamId, role, alias, teamAlias }) => ({ ref, id, name, school, wins, losses, teamId, role, alias, teamAlias })),
    teams: teams.map(({ ref, id, name, side, alias }) => ({ ref, id, name, side, alias })),
  };
  const { commitment, sealed } = sealMapping(secret, roundId, JSON.stringify(mapping));

  return {
    roundId,
    version: 1,
    commitment,
    sealed,
    cards: participants.map(({ ref, alias, teamAlias, role }) => ({ ref, alias, teamAlias, role })),
    teamCards: teams.map(({ ref, alias, side }) => ({ ref, alias, side })),
    locked: false,
    lockedAt: null,
    ballots: [],
  };
}

function canonicalBallot(ballot: Omit<BlindBallot, 'commitment' | 'submittedAt'>): string {
  const sorted = (record: Record<string, number>): [string, number][] => Object.entries(record).sort(([left], [right]) => left.localeCompare(right));
  return JSON.stringify({
    id: ballot.id,
    judge: ballot.judge,
    rankings: ballot.rankings,
    speakerPoints: sorted(ballot.speakerPoints),
    rubric: sorted(ballot.rubric),
  });
}

/**
 * Lock the round with every submitted ballot. Aliases must belong to the
 * round; each ballot is committed before locking so later edits are visible.
 */
export function lockRound(round: BlindRound, ballots: BlindBallotInput[], now: Date = new Date()): BlindRound {
  if (!round || round.version !== 1) throw new Error('Unknown blind round.');
  if (round.locked) throw new Error('This round is already locked.');
  const aliases = new Set(round.cards.map(card => card.alias));
  const seenJudges = new Set<string>();
  const locked: BlindBallot[] = (Array.isArray(ballots) ? ballots : []).map((ballot, index) => {
    const judge = clampText(ballot?.judge) || `Judge ${index + 1}`;
    if (seenJudges.has(judge)) throw new Error(`Judge ${judge} already submitted a ballot.`);
    seenJudges.add(judge);
    const rankings = (Array.isArray(ballot?.rankings) ? ballot.rankings : []).map(alias => clampText(alias, 40));
    if (!rankings.length) throw new Error(`Judge ${judge} has an empty ranking.`);
    for (const alias of rankings) if (!aliases.has(alias)) throw new Error(`Unknown blind alias: ${alias}`);
    const speakerPoints: Record<string, number> = {};
    for (const [alias, value] of Object.entries(ballot?.speakerPoints ?? {})) {
      if (!aliases.has(alias)) throw new Error(`Unknown blind alias: ${alias}`);
      if (Number.isFinite(Number(value))) speakerPoints[alias] = Math.max(0, Math.min(100, Number(value)));
    }
    const rubric: Record<string, number> = {};
    for (const [criterion, value] of Object.entries(ballot?.rubric ?? {})) {
      if (Number.isFinite(Number(value))) rubric[clampText(criterion, 60) || 'criterion'] = Number(value);
    }
    const payload = { id: clampText(ballot?.id) || `ballot-${index + 1}`, judge, rankings, speakerPoints, rubric };
    return {
      ...payload,
      commitment: sha256Hex(`${round.commitment}|${canonicalBallot(payload)}`),
      submittedAt: now.toISOString(),
    };
  });
  if (!locked.length) throw new Error('At least one ballot is required before locking.');
  return { ...round, locked: true, lockedAt: now.toISOString(), ballots: locked };
}

/** Recompute one ballot's commitment; false means it was edited after locking. */
export function verifyBlindBallot(round: BlindRound, ballot: BlindBallot): boolean {
  const { commitment, submittedAt, ...payload } = ballot;
  void submittedAt;
  return sha256Hex(`${round.commitment}|${canonicalBallot(payload)}`) === commitment;
}

/**
 * Open the sealed mapping. Refuses before the round is locked and refuses a
 * secret that does not reproduce the commitment.
 */
export function unmaskRound(round: BlindRound, secret: string, now: Date = new Date()): UnmaskedRound {
  if (!round?.locked) throw new Error('Ballots must lock before the blind round can be unmasked.');
  const plaintext = openMapping(String(secret ?? ''), round.roundId, round.sealed, round.commitment);
  const mapping = JSON.parse(plaintext) as {
    participants: (BlindParticipantInput & { ref: string; alias: string; teamAlias: string | null })[];
    teams: (BlindTeamInput & { ref: string; alias: string; side: 'prop' | 'opp' | 'neutral' })[];
  };
  return {
    roundId: round.roundId,
    revealedAt: now.toISOString(),
    participants: mapping.participants,
    teams: mapping.teams,
    ballotCommitments: round.ballots.map(ballot => ballot.commitment),
  };
}

/** True when a public card or round leaks one of the protected names. */
export function leaksIdentity(publicValue: unknown, protectedNames: string[]): string[] {
  const haystack = JSON.stringify(publicValue ?? '').toLowerCase();
  return protectedNames
    .map(name => String(name ?? '').trim())
    .filter(name => name.length >= 2 && haystack.includes(name.toLowerCase()));
}
