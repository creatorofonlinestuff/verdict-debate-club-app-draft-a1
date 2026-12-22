// Typed client for /api/debate-coach. The server owns grounding, score bounds
// and the provider cascade; this module only shapes the request and narrows the
// reply so the UI never has to guess which mode it received.

import type { FlowCard } from './flow';
import { localApi } from './local-api';

export type DebateCoachMode = 'sparring' | 'rebuttal' | 'rfd';
export type CoachSide = 'proposition' | 'opposition' | 'neutral';

export type CoachFlowNode = {
  id: string;
  side: CoachSide;
  kind: FlowCard['kind'];
  claim: string;
  warrant: string;
  impact: string;
  status: FlowCard['status'];
  segmentIndex: number;
};

export type DebateCoachInput = {
  mode: DebateCoachMode;
  motion: string;
  side: 'proposition' | 'opposition';
  formatId: string;
  nodes: CoachFlowNode[];
  focusNodeId?: string;
  message?: string;
  transcript?: string;
};

export type SparringReply = {
  mode: 'sparring';
  clashes: { nodeId: string; counterClaim: string; warrant: string; impact: string; poi: string }[];
  pois: { nodeId: string; question: string }[];
  droppedExploits: { nodeId: string; why: string }[];
  nextMove: string;
};

export type RebuttalReply = {
  mode: 'rebuttal';
  nodeId: string;
  signpost: string;
  counterWarrant: string;
  empiricalExample: string;
  weighing: { magnitude: string; probability: string; timeframe: string };
  poi: string;
  nextAction: string;
};

export type RfdReply = {
  mode: 'rfd';
  winner: 'proposition' | 'opposition' | 'tie';
  decisionMargin: number;
  rfdParagraphs: string[];
  votingIssues: { nodeId: string; side: CoachSide; title: string; detail: string; weight: number }[];
  dropped: { nodeId: string; side: CoachSide; claim: string }[];
  speakerScores: { segmentIndex: number; points: number; scale: string; bounds: { min: number; max: number } }[];
  nextArgument: { target: string; rebuttal: string; weighing: string; poi: string };
};

export type CoachReply = (SparringReply | RebuttalReply | RfdReply) & {
  provider?: string;
  offline?: boolean;
  degraded?: boolean;
  sandbox?: boolean;
  hybrid?: boolean;
};

/** The flow cards the coach is allowed to know about. Nothing else is sent. */
export function coachNodesFromCards(cards: FlowCard[]): CoachFlowNode[] {
  return cards.slice(0, 40).map(card => ({
    id: card.id,
    side: card.side,
    kind: card.kind,
    claim: card.claim,
    warrant: card.warrant,
    impact: card.impact,
    status: card.status,
    segmentIndex: card.segmentIndex,
  }));
}

export async function requestDebateCoach(input: DebateCoachInput, accessToken?: string): Promise<CoachReply> {
  return localApi<CoachReply>('/api/debate-coach', {
    method: 'POST',
    headers: accessToken ? { authorization: `Bearer ${accessToken}` } : undefined,
    body: input,
  });
}

export function isSparringReply(reply: CoachReply): reply is SparringReply & CoachReply {
  return reply.mode === 'sparring';
}

export function isRebuttalReply(reply: CoachReply): reply is RebuttalReply & CoachReply {
  return reply.mode === 'rebuttal';
}

export function isRfdReply(reply: CoachReply): reply is RfdReply & CoachReply {
  return reply.mode === 'rfd';
}
