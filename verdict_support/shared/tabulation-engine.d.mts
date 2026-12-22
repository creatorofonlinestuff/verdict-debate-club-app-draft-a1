export type TabFormatId = 'bp' | 'wsdc' | 'pf' | 'ld';

export type TabTeamInput = { id: string; name?: string; institution?: string; seed?: number; speakers?: { id?: string; name?: string }[] };
export type TabTeam = { id: string; name: string; institution: string; seed: number; speakers: { id: string; name: string }[] };

export type TabRoomEntry = { teamId: string; position: string; points: number; speakerPoints: number[] };
export type TabRoom = { roomId: string; round: number; teams: TabRoomEntry[] };
export type TabRound = { round: number; rooms: TabRoom[] };
export type TabTournament = { schema: number; id: string; formatId: TabFormatId; dropSpeakerPoints: boolean; teams: TabTeam[]; rounds: TabRound[] };

export type TabStanding = {
  teamId: string; team: string; institution: string; seed: number; rounds: number;
  teamPoints: number; speakerTotal: number; speakerAdjusted: number; wins: number; margin: number;
  opponents: string[]; positions: string[]; headToHead: number; rank: number;
};

export type TabPairing = { round: number; rooms: { round: number; roomId: string; teams: { teamId: string; position: string }[] }[]; byes: string[] };

export const TABULATION_SCHEMA: number;
export const FORMAT_RULES: Readonly<Record<TabFormatId, {
  id: TabFormatId; name: string; teamsPerRoom: number; speakersPerTeam: number;
  positions: readonly string[]; positionPoints: Readonly<Record<string, number>>;
  government: readonly string[]; opposition: readonly string[]; speakerBounds: Readonly<{ min: number; max: number }>;
}>>;

export function normalizeFormat(formatId: unknown): TabFormatId;
export function formatRules(formatId: unknown): typeof FORMAT_RULES[TabFormatId];
export function normalizeTeam(raw: unknown, index?: number): TabTeam | null;
export function createTournament(input?: { id?: string; formatId?: string; dropSpeakerPoints?: boolean; teams?: TabTeamInput[] }): TabTournament;
export function pointsFor(formatId: unknown, position: string, rank?: number): number;
export function recordRoom(tournament: TabTournament, room: { roomId?: string; round?: number; teams: { teamId: string; position?: string; rank?: number; speakerPoints?: number[] }[] }): { tournament: TabTournament; ok: boolean; reason?: string; room?: TabRoom };
export function teamResults(tournament: TabTournament): Map<string, { round: number; roomId: string; position: string; points: number; speakerPoints: number[]; opponents: string[] }[]>;
export function computeStandings(tournament: TabTournament, options?: { dropSpeakerPoints?: boolean }): TabStanding[];
export function compareStandings(left: TabStanding, right: TabStanding): number;
export function pairNextRound(tournament: TabTournament, options?: Record<string, unknown>): TabPairing;
export function validateRound(tournament: TabTournament, round: Partial<TabPairing>): string[];
export function buildBreakBracket(standings: TabStanding[], size?: number): { size: number; qualified: string[]; rounds: { round: number; matches: { id: string; round: number; teamA: { seed: number; teamId: string; team: string }; teamB: { seed: number; teamId: string; team: string }; winner: null }[] }[] };
export function seedTournament(teamCount?: number, formatId?: string, seed?: number): { random: () => number; tournament: TabTournament };
export function playRound(tournament: TabTournament, pairing: TabPairing, random: () => number): TabTournament;
