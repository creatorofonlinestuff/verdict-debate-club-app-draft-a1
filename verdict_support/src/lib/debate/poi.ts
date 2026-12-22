// Live Point-of-Information (POI) queue for competitive rounds. The engine is
// pure and clock-injected so the arena can run it against server time while the
// tests pin every rule: protected-time windows, per-bench fairness, cooldowns,
// offer expiry and acceptance telemetry.

export type PoiSide = 'proposition' | 'opposition';
export type PoiStatus = 'pending' | 'accepted' | 'declined' | 'expired' | 'withdrawn';

export type PoiOffer = {
  id: string;
  fromSide: PoiSide;
  fromLabel: string;
  toSegmentIndex: number;
  status: PoiStatus;
  offeredAtMs: number;
  resolvedAtMs: number | null;
};

export type PoiRules = {
  /** Offers that may wait at once across both benches. */
  maxPending: number;
  /** Offers one bench may have waiting at once. */
  maxPendingPerSide: number;
  /** Accepted POIs per speech before the speaker is full. */
  maxAcceptedPerSpeech: number;
  /** A bench waits this long after its last offer; both benches wait after a resolution. */
  cooldownMs: number;
  /** A pending offer expires after this long. */
  offerTtlMs: number;
  /** Minimum remaining speech time before an offer is worth making. */
  minRemainingMs: number;
};

export type PoiQueueState = {
  segmentIndex: number;
  speakerSide: PoiSide;
  offers: PoiOffer[];
  acceptedThisSpeech: number;
  declinedThisSpeech: number;
  nextId: number;
  lastOfferedAtMs: Record<PoiSide, number>;
  lastResolvedAtMs: number;
};

export type PoiActionResult =
  | { ok: true; state: PoiQueueState; offer?: PoiOffer; message: string }
  | { ok: false; state: PoiQueueState; reason: string };

export type PoiTelemetry = {
  offered: number;
  accepted: number;
  declined: number;
  expired: number;
  withdrawn: number;
  pending: number;
  acceptanceRate: number;
  perSide: Record<PoiSide, { offered: number; accepted: number; declined: number; expired: number }>;
  averageResponseMs: number;
  fastestAcceptMs: number | null;
  bySegment: { segmentIndex: number; offered: number; accepted: number; declined: number; expired: number }[];
};

export const DEFAULT_POI_RULES: PoiRules = Object.freeze({
  maxPending: 2,
  maxPendingPerSide: 1,
  maxAcceptedPerSpeech: 2,
  cooldownMs: 15_000,
  offerTtlMs: 20_000,
  minRemainingMs: 15_000,
});

const normalizeSide = (value: unknown): PoiSide => value === 'opposition' ? 'opposition' : 'proposition';
const opposite = (side: PoiSide): PoiSide => side === 'proposition' ? 'opposition' : 'proposition';

const normalizeRules = (rules?: Partial<PoiRules>): PoiRules => {
  const merged = { ...DEFAULT_POI_RULES, ...(rules ?? {}) };
  return {
    maxPending: Math.max(1, Math.min(6, Math.round(merged.maxPending))),
    maxPendingPerSide: Math.max(1, Math.min(3, Math.round(merged.maxPendingPerSide))),
    maxAcceptedPerSpeech: Math.max(0, Math.min(6, Math.round(merged.maxAcceptedPerSpeech))),
    cooldownMs: Math.max(0, Math.min(120_000, Math.round(merged.cooldownMs))),
    offerTtlMs: Math.max(1_000, Math.min(120_000, Math.round(merged.offerTtlMs))),
    minRemainingMs: Math.max(0, Math.min(120_000, Math.round(merged.minRemainingMs))),
  };
};

const clone = (state: PoiQueueState): PoiQueueState => ({
  ...state,
  offers: state.offers.map(offer => ({ ...offer })),
  lastOfferedAtMs: { ...state.lastOfferedAtMs },
});

export function createPoiQueueState(speakerSide: PoiSide = 'proposition', segmentIndex = 0): PoiQueueState {
  return {
    segmentIndex: Math.max(0, Math.round(segmentIndex)),
    speakerSide: normalizeSide(speakerSide),
    offers: [],
    acceptedThisSpeech: 0,
    declinedThisSpeech: 0,
    nextId: 1,
    lastOfferedAtMs: { proposition: -Infinity, opposition: -Infinity },
    lastResolvedAtMs: -Infinity,
  };
}

export type OfferPoiInput = {
  fromSide: PoiSide;
  fromLabel?: string;
  nowMs: number;
  /** Derived from the timer: protected time over, before the POI close window. */
  windowOpen: boolean;
  remainingMs?: number;
  rules?: Partial<PoiRules>;
};

/** Offer a POI to the current speaker. Every rejection explains itself. */
export function offerPoi(state: PoiQueueState, input: OfferPoiInput): PoiActionResult {
  const rules = normalizeRules(input.rules);
  const now = Math.max(0, Math.round(input.nowMs));
  const fromSide = normalizeSide(input.fromSide);
  const current = expirePois(state, now).state;

  if (!input.windowOpen) return { ok: false, state: current, reason: 'The POI window is closed for this speech.' };
  if (fromSide === current.speakerSide) return { ok: false, state: current, reason: 'You can only offer a POI to the opposing bench.' };
  if (Number.isFinite(input.remainingMs) && (input.remainingMs ?? 0) < rules.minRemainingMs) {
    return { ok: false, state: current, reason: `Too little speech time left (under ${Math.ceil(rules.minRemainingMs / 1000)}s) for a POI.` };
  }
  if (current.acceptedThisSpeech >= rules.maxAcceptedPerSpeech) {
    return { ok: false, state: current, reason: 'This speaker has already taken the maximum number of POIs.' };
  }
  const pending = current.offers.filter(offer => offer.status === 'pending');
  if (pending.length >= rules.maxPending) return { ok: false, state: current, reason: 'The POI queue is full.' };
  if (pending.filter(offer => offer.fromSide === fromSide).length >= rules.maxPendingPerSide) {
    return { ok: false, state: current, reason: 'Your bench already has a POI waiting.' };
  }
  const lastActivity = Math.max(current.lastOfferedAtMs[fromSide], current.lastResolvedAtMs);
  if (now - lastActivity < rules.cooldownMs) {
    const wait = Math.ceil((rules.cooldownMs - (now - lastActivity)) / 1000);
    return { ok: false, state: current, reason: `Cooldown: wait ${wait}s before offering again.` };
  }

  const offer: PoiOffer = {
    id: `poi-${current.nextId}`,
    fromSide,
    fromLabel: String(input.fromLabel ?? (fromSide === 'proposition' ? 'Proposition bench' : 'Opposition bench')).slice(0, 80),
    toSegmentIndex: current.segmentIndex,
    status: 'pending',
    offeredAtMs: now,
    resolvedAtMs: null,
  };
  const next: PoiQueueState = {
    ...current,
    offers: [...current.offers, offer],
    nextId: current.nextId + 1,
    lastOfferedAtMs: { ...current.lastOfferedAtMs, [fromSide]: now },
  };
  return { ok: true, state: next, offer: { ...offer }, message: 'POI offered - waiting for the speaker.' };
}

function resolve(state: PoiQueueState, offerId: string, status: Exclude<PoiStatus, 'pending'>, nowMs: number, rules?: Partial<PoiRules>): PoiActionResult {
  const now = Math.max(0, Math.round(nowMs));
  const current = expirePois(state, now, rules).state;
  const target = current.offers.find(offer => offer.id === String(offerId));
  if (!target) return { ok: false, state: current, reason: 'That POI offer no longer exists.' };
  if (target.status !== 'pending') return { ok: false, state: current, reason: `That POI was already ${target.status}.` };
  if (target.toSegmentIndex !== current.segmentIndex) return { ok: false, state: current, reason: 'That POI belongs to an earlier speech.' };
  if (status === 'accepted' && current.acceptedThisSpeech >= normalizeRules(rules).maxAcceptedPerSpeech) {
    return { ok: false, state: current, reason: 'The speaker has already taken the maximum number of POIs.' };
  }
  const next = clone(current);
  const offer = next.offers.find(entry => entry.id === target.id)!;
  offer.status = status;
  offer.resolvedAtMs = now;
  next.lastResolvedAtMs = now;
  if (status === 'accepted') next.acceptedThisSpeech += 1;
  if (status === 'declined') next.declinedThisSpeech += 1;
  const message = status === 'accepted' ? 'POI accepted - the speaker yields the floor.' : status === 'declined' ? 'POI declined.' : status === 'withdrawn' ? 'POI withdrawn.' : 'POI expired.';
  return { ok: true, state: next, offer: { ...offer }, message };
}

export function acceptPoi(state: PoiQueueState, offerId: string, nowMs: number, rules?: Partial<PoiRules>): PoiActionResult {
  return resolve(state, offerId, 'accepted', nowMs, rules);
}

export function declinePoi(state: PoiQueueState, offerId: string, nowMs: number, rules?: Partial<PoiRules>): PoiActionResult {
  return resolve(state, offerId, 'declined', nowMs, rules);
}

export function withdrawPoi(state: PoiQueueState, offerId: string, nowMs: number, rules?: Partial<PoiRules>): PoiActionResult {
  return resolve(state, offerId, 'withdrawn', nowMs, rules);
}

/** Expire stale pending offers. Safe to call on every timer tick. */
export function expirePois(state: PoiQueueState, nowMs: number, rules?: Partial<PoiRules>): { state: PoiQueueState; expired: PoiOffer[] } {
  const ttl = normalizeRules(rules).offerTtlMs;
  const now = Math.max(0, Math.round(nowMs));
  const expired: PoiOffer[] = [];
  const offers = state.offers.map(offer => {
    if (offer.status !== 'pending' || now - offer.offeredAtMs < ttl) return offer;
    const next = { ...offer, status: 'expired' as PoiStatus, resolvedAtMs: now };
    expired.push(next);
    return next;
  });
  if (!expired.length) return { state, expired };
  return {
    state: { ...state, offers, lastResolvedAtMs: Math.max(state.lastResolvedAtMs, ...expired.map(offer => offer.resolvedAtMs ?? now)) },
    expired,
  };
}

/** Move to the next speech: close any pending offers from the previous one. */
export function advancePoiSegment(state: PoiQueueState, segmentIndex: number, speakerSide: PoiSide, nowMs: number): PoiQueueState {
  const now = Math.max(0, Math.round(nowMs));
  const targetIndex = Math.max(0, Math.round(segmentIndex));
  const offers = state.offers.map(offer => offer.status === 'pending' && offer.toSegmentIndex !== targetIndex
    ? { ...offer, status: 'expired' as PoiStatus, resolvedAtMs: now }
    : offer);
  return {
    ...state,
    segmentIndex: targetIndex,
    speakerSide: normalizeSide(speakerSide),
    offers,
    acceptedThisSpeech: 0,
    declinedThisSpeech: 0,
  };
}

/** Pending offers in queue order - the UI shows this list to the speaker. */
export function pendingPois(state: PoiQueueState): PoiOffer[] {
  return state.offers.filter(offer => offer.status === 'pending').sort((left, right) => left.offeredAtMs - right.offeredAtMs);
}

export function poiTelemetry(state: PoiQueueState): PoiTelemetry {
  const perSide: PoiTelemetry['perSide'] = {
    proposition: { offered: 0, accepted: 0, declined: 0, expired: 0 },
    opposition: { offered: 0, accepted: 0, declined: 0, expired: 0 },
  };
  const bySegment = new Map<number, { offered: number; accepted: number; declined: number; expired: number }>();
  const responseTimes: number[] = [];
  const acceptTimes: number[] = [];
  let accepted = 0;
  let declined = 0;
  let expired = 0;
  let withdrawn = 0;
  for (const offer of state.offers) {
    const side = perSide[offer.fromSide];
    side.offered += 1;
    const segment = bySegment.get(offer.toSegmentIndex) ?? { offered: 0, accepted: 0, declined: 0, expired: 0 };
    segment.offered += 1;
    if (offer.status === 'accepted') { accepted += 1; side.accepted += 1; segment.accepted += 1; }
    if (offer.status === 'declined') { declined += 1; side.declined += 1; segment.declined += 1; }
    if (offer.status === 'expired') { expired += 1; side.expired += 1; segment.expired += 1; }
    if (offer.status === 'withdrawn') withdrawn += 1;
    if (offer.resolvedAtMs !== null) {
      const response = Math.max(0, offer.resolvedAtMs - offer.offeredAtMs);
      responseTimes.push(response);
      if (offer.status === 'accepted') acceptTimes.push(response);
    }
    bySegment.set(offer.toSegmentIndex, segment);
  }
  const resolved = accepted + declined + expired + withdrawn;
  return {
    offered: state.offers.length,
    accepted,
    declined,
    expired,
    withdrawn,
    pending: state.offers.filter(offer => offer.status === 'pending').length,
    acceptanceRate: resolved ? Math.round((accepted / resolved) * 1000) / 1000 : 0,
    perSide,
    averageResponseMs: responseTimes.length ? Math.round(responseTimes.reduce((sum, value) => sum + value, 0) / responseTimes.length) : 0,
    fastestAcceptMs: acceptTimes.length ? Math.min(...acceptTimes) : null,
    bySegment: [...bySegment.entries()].sort((left, right) => left[0] - right[0]).map(([segmentIndex, counts]) => ({ segmentIndex, ...counts })),
  };
}

/** The side that should be offering a POI to the current speaker. */
export function offeringSide(state: PoiQueueState): PoiSide {
  return opposite(state.speakerSide);
}
