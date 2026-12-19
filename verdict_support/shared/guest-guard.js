// Guest-access firewall rules shared by the server (server.mjs) and the
// tests. Pure functions only: the server supplies counts and hashes, this
// module decides. Everything here is an explainable product heuristic.

export const GUEST_CAP_DEFAULT = 3;
export const APPEAL_LIMIT = 2;
export const APPEAL_WINDOW_MS = 86_400_000;

export function normalizeGuestCap(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(5, Math.max(2, Math.round(number))) : GUEST_CAP_DEFAULT;
}

/**
 * Decide whether a new guest account may be created.
 * - Same device fingerprint at the cap: blocked (strongest signal).
 * - IP alone: allowed while under cap, flagged as a shared network.
 * - IP far over the cap: blocked (invites an appeal), unless the network has
 *   an approved appeal pass, so a school Wi-Fi is not punished for its size.
 */
export function evaluateGuestCap({ ipCount = 0, deviceCount = 0, cap = GUEST_CAP_DEFAULT, networkExempt = false } = {}) {
  const limit = normalizeGuestCap(cap);
  const ip = Math.max(0, Math.floor(Number(ipCount) || 0));
  const device = Math.max(0, Math.floor(Number(deviceCount) || 0));
  if (device >= limit) {
    return { allowed: false, sharedNetwork: false, reason: `This device already has ${device} guest accounts (limit ${limit}). If these are different people using one browser, appeal and a reviewer will decide.` };
  }
  if (!networkExempt && ip >= limit + 5) {
    return { allowed: false, sharedNetwork: true, reason: `This network already has ${ip} guest accounts. On a shared school or library network, appeal and a reviewer can raise the limit.` };
  }
  if (!networkExempt && ip >= limit) {
    return { allowed: true, sharedNetwork: true, reason: 'Shared network detected - allowed because this device is new.' };
  }
  return { allowed: true, sharedNetwork: false, reason: '' };
}

/** Appeal rate limit: at most `maximum` appeals per rolling window. */
export function appealAllowance(recentTimestamps, nowMs, maximum = APPEAL_LIMIT, windowMs = APPEAL_WINDOW_MS) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const recent = (Array.isArray(recentTimestamps) ? recentTimestamps : [])
    .map(Number)
    .filter(at => Number.isFinite(at) && at > now - windowMs && at <= now)
    .sort((a, b) => a - b);
  const remaining = Math.max(0, maximum - recent.length);
  return {
    remaining,
    canAppeal: remaining > 0,
    nextAtMs: remaining > 0 ? null : recent[0] + windowMs,
  };
}

/** Validate the AI reviewer's structured decision. */
export function normalizeAppealDecision(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const approved = raw.approved === true;
  const confidenceRaw = Number(raw.confidence);
  const confidence = Number.isFinite(confidenceRaw) ? Math.min(1, Math.max(0, confidenceRaw)) : 0.5;
  const reason = typeof raw.reason === 'string' ? raw.reason.replace(/\s+/g, ' ').trim().slice(0, 400) : '';
  if (!reason) return null;
  const passRaw = Number(raw.temporaryPassHours);
  const temporaryPassHours = Number.isFinite(passRaw) ? Math.min(168, Math.max(1, Math.round(passRaw))) : undefined;
  return {
    approved,
    confidence: Math.round(confidence * 100) / 100,
    reason,
    ...(temporaryPassHours !== undefined ? { temporaryPassHours } : {}),
  };
}

/**
 * Conservative decision used only when no AI provider is configured or the AI
 * call fails. It never overrides a prior denial and only restores access for a
 * first-time appeal from an account with real saved activity.
 */
export function offlineAppealDecision({ accountAgeDays = 0, activityCount = 0, priorAppeals = 0, priorDenials = 0, sharedNetwork = false } = {}) {
  if (priorDenials > 0) {
    return { approved: false, confidence: 0.6, reason: 'A previous appeal on this account was denied. Keep your saved work and try again in a new review window, or ask your club organiser.' };
  }
  if (priorAppeals >= 1 && activityCount < 3) {
    return { approved: false, confidence: 0.55, reason: 'The earlier appeal did not show enough saved activity. Practise a little more, then appeal again.' };
  }
  if (activityCount >= 3 && accountAgeDays >= 1 && sharedNetwork) {
    return { approved: true, confidence: 0.45, reason: 'Local review: genuine saved activity plus a shared-network signal, so access is restored for now.', temporaryPassHours: 24 };
  }
  if (activityCount >= 3 && accountAgeDays >= 1) {
    return { approved: true, confidence: 0.4, reason: 'Local review: the account has genuine saved activity and no prior denial, so access is restored for now.', temporaryPassHours: 24 };
  }
  return { approved: false, confidence: 0.5, reason: 'Local review could not find enough saved activity to restore access yet. Your work is preserved - practise a little more and appeal again.' };
}
