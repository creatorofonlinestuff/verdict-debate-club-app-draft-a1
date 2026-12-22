export type CoachSide = 'proposition' | 'opposition' | 'neutral';
export type CoachMode = 'sparring' | 'rebuttal' | 'rfd';
export type CoachNodeKind = 'argument' | 'rebuttal' | 'extension' | 'poi' | 'weighing';
export type CoachNodeStatus = 'open' | 'answered' | 'dropped' | 'extended';

export type CoachFlowNode = {
  id: string;
  side: CoachSide;
  kind: CoachNodeKind;
  claim: string;
  warrant: string;
  impact: string;
  status: CoachNodeStatus;
  segmentIndex: number;
  label?: string;
};

export type CoachInput = {
  mode: CoachMode;
  motion: string;
  side: 'proposition' | 'opposition';
  formatId: string;
  nodes: CoachFlowNode[];
  focusNodeId: string;
  message: string;
  transcript: string;
  history: { role: 'opponent' | 'learner'; text: string }[];
};

export type CoachPrompt = { systemInstruction: string; conversation: string; maxTokens: number };
export type CoachScoreBounds = { min: number; max: number };

export const DEBATE_COACH_MODES: readonly CoachMode[];
export const DEBATE_COACH_SCHEMA: number;
export const SPEAKER_SCORE_BOUNDS: Readonly<Record<'bp' | 'wsdc' | 'pf' | 'ld', Readonly<CoachScoreBounds>>>;

export function sanitizeCoachText(value: unknown, max?: number): string;
export function formatGuidance(formatId: unknown): string;
export function normalizeCoachFormat(value: unknown): 'bp' | 'wsdc' | 'pf' | 'ld';
export function speakerScoreBounds(formatId: unknown): Readonly<CoachScoreBounds>;
export function clampSpeakerScore(points: unknown, formatId?: unknown): number;
export function normalizeFlowNodes(raw: unknown, limit?: number): CoachFlowNode[];
export function labelFlowNodes(nodes: CoachFlowNode[]): CoachFlowNode[];
export function normalizeCoachRequest(body: unknown): { ok: true; input: CoachInput } | { ok: false; error: string };
export function buildCoachPrompt(input: CoachInput): CoachPrompt;
export function extractCoachJson(text: unknown): unknown;
export function unknownCitations(text: unknown, nodes: CoachFlowNode[]): string[];
export function parseCoachReply(mode: CoachMode, text: unknown, nodes: CoachFlowNode[], formatId?: string): { reply: Record<string, unknown>; rejected: string[] } | null;
export function nodeCalculus(node: CoachFlowNode): { magnitude: number; probability: number; timeframe: number; reversibility: number };
export function nodeWeight(node: CoachFlowNode): number;
export function deterministicRfd(input: CoachInput): Record<string, unknown>;
export function deterministicRebuttal(input: CoachInput): Record<string, unknown> | null;
export function deterministicSparring(input: CoachInput): Record<string, unknown>;
export function deterministicCoachReply(input: CoachInput): Record<string, unknown>;
export function mergeHybridRfd(input: CoachInput, parsedReply: Record<string, unknown> | null): Record<string, unknown>;
export function prepareCoachTurn(body: unknown):
  | { ok: true; input: CoachInput; prompt: CoachPrompt; fallback: Record<string, unknown> }
  | { ok: false; error: string };
export function finishCoachTurn(input: CoachInput, providerReply: string, provider?: string): Record<string, unknown>;
