// Shared shapes for the debate-math kernels.
//
// The graph types are intentionally structural: speech-to-flow units, the room
// reducer cards and the AI refiner all speak the same node/edge language, so a
// validator can police a model payload without importing the room.

export type FlowUnitKind = 'claim' | 'warrant' | 'impact' | 'rebuttal' | 'poi' | 'weighing';

export type FlowEdgeKind = 'rebuts' | 'weighs_against' | 'concedes' | 'supports';

export type DebateSide = 'proposition' | 'opposition';

export type DebateFlowNode = {
  id: string;
  seatId: string;
  teamId: string;
  side: DebateSide;
  /** 0-based speaking order in the round. */
  speechIndex: number;
  kind: FlowUnitKind;
  text: string;
  /** Extractor confidence, 0..1. */
  confidence: number;
  /** Judge-tagged new matter in a whip / summary / reply. */
  isJudgeTaggedNewMatter?: boolean;
  /** A POI was accepted and engaged cleanly. */
  poiAccepted?: boolean;
};

export type DebateFlowEdge = {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  kind: FlowEdgeKind;
  /** 0..1, defaults to 1. */
  weight?: number;
};
