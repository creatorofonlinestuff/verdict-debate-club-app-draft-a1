export const GUEST_CAP_DEFAULT: number;
export const APPEAL_LIMIT: number;
export const APPEAL_WINDOW_MS: number;

export type GuestCapDecision = { allowed: boolean; sharedNetwork: boolean; reason: string };

export function normalizeGuestCap(value: unknown): number;
export function evaluateGuestCap(input?: { ipCount?: number; deviceCount?: number; cap?: number; networkExempt?: boolean }): GuestCapDecision;
export function appealAllowance(recentTimestamps: unknown, nowMs: number, maximum?: number, windowMs?: number): { remaining: number; canAppeal: boolean; nextAtMs: number | null };

export type AppealDecision = { approved: boolean; confidence: number; reason: string; temporaryPassHours?: number };

export function normalizeAppealDecision(raw: unknown): AppealDecision | null;
export function offlineAppealDecision(input?: { accountAgeDays?: number; activityCount?: number; priorAppeals?: number; priorDenials?: number; sharedNetwork?: boolean }): AppealDecision;
