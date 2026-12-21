// Tournament QR payloads: join a room and hydrate the round offline.
//
// A QR code is the only channel that works with no network in a crowded hall,
// so it carries the whole room card, not just a URL:
//
//   verdict://room/CODE?d=<urlencoded JSON>
//   { v: 1, code, role?, roundId?, motion?, timer?, aliases?, judges? }
//
// The parser also accepts the web link (/arena/CODE), the older
// verdictsupport://arena/CODE deep link, a bare room code, and a raw JSON
// blob, so a code printed by any Verdict surface joins the same room.

export type JoinRole = 'debater' | 'judge' | 'organiser';

export type RoomQrTimer = { formatId?: string; segmentIndex?: number; endsAt?: number };

export type RoomQrPayload = {
  v: 1;
  code: string;
  role?: JoinRole;
  roundId?: string;
  motion?: string;
  side?: 'prop' | 'opp';
  timer?: RoomQrTimer;
  aliases?: string[];
  judges?: string[];
};

const ROLES: JoinRole[] = ['debater', 'judge', 'organiser'];
const MAX_CODE = 32;

export function sanitizeRoomCode(value: unknown): string {
  return String(value ?? '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, MAX_CODE);
}

const cleanText = (value: unknown, max = 400): string | undefined => {
  const text = String(value ?? '').trim().slice(0, max);
  return text || undefined;
};

const cleanList = (value: unknown, max = 40): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const list = value.map(item => cleanText(item, 80)).filter((item): item is string => Boolean(item)).slice(0, max);
  return list.length ? list : undefined;
};

function cleanTimer(value: unknown): RoomQrTimer | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const row = value as Record<string, unknown>;
  const timer: RoomQrTimer = {};
  const formatId = cleanText(row.formatId, 40);
  if (formatId) timer.formatId = formatId;
  const segmentIndex = Number(row.segmentIndex);
  if (Number.isFinite(segmentIndex)) timer.segmentIndex = Math.max(0, Math.round(segmentIndex));
  const endsAt = Number(row.endsAt);
  if (Number.isFinite(endsAt) && endsAt > 0) timer.endsAt = endsAt;
  return Object.keys(timer).length ? timer : undefined;
}

/** Validate an untrusted JSON payload into the typed room card. */
export function normalizeRoomQr(value: unknown): RoomQrPayload | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const code = sanitizeRoomCode(row.code);
  if (!code) return null;
  const payload: RoomQrPayload = { v: 1, code };
  const role = String(row.role ?? '') as JoinRole;
  if (ROLES.includes(role)) payload.role = role;
  const roundId = cleanText(row.roundId, 80);
  if (roundId) payload.roundId = roundId;
  const motion = cleanText(row.motion, 400);
  if (motion) payload.motion = motion;
  if (row.side === 'prop' || row.side === 'opp') payload.side = row.side;
  const timer = cleanTimer(row.timer);
  if (timer) payload.timer = timer;
  const aliases = cleanList(row.aliases);
  if (aliases) payload.aliases = aliases;
  const judges = cleanList(row.judges);
  if (judges) payload.judges = judges;
  return payload;
}

/** Build the deep link a tournament display shows. */
export function encodeRoomQr(payload: RoomQrPayload): string {
  const code = sanitizeRoomCode(payload.code);
  const { code: _code, v: _v, ...rest } = payload;
  void _code;
  void _v;
  return `verdict://room/${code}?d=${encodeURIComponent(JSON.stringify({ v: 1, ...rest }))}`;
}

/**
 * Parse a scanned string. Returns null only when nothing joinable is present;
 * a valid room code with a corrupt data blob still yields the code so a
 * debater can join and re-sync when the network returns.
 */
export function parseRoomQr(text: string): RoomQrPayload | null {
  const raw = String(text ?? '').trim();
  if (!raw) return null;

  if (raw.startsWith('{')) {
    try {
      return normalizeRoomQr(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  let code = '';
  let query = '';
  const deep = raw.match(/^verdict:\/\/room\/([^/?#]+)(?:\?([^#]*))?/i);
  if (deep) {
    code = deep[1];
    query = deep[2] ?? '';
  } else {
    const arena = raw.match(/\/(?:arena|room)\/([^/?#]+)(?:\?([^#]*))?/i);
    if (arena) {
      code = arena[1];
      query = arena[2] ?? '';
    } else if (/^[A-Za-z0-9-]+$/.test(raw)) {
      code = raw;
    }
  }
  const clean = sanitizeRoomCode(code);
  if (!clean) return null;

  const params = new URLSearchParams(query);
  const data = params.get('d') ?? params.get('data');
  if (!data) {
    const direct: Record<string, unknown> = { v: 1, code: clean };
    const motion = params.get('motion');
    if (motion) direct.motion = motion;
    const roundId = params.get('round');
    if (roundId) direct.roundId = roundId;
    const role = params.get('role');
    if (role) direct.role = role;
    return normalizeRoomQr(direct);
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(decodeURIComponent(data));
  } catch {
    return { v: 1, code: clean };
  }
  const normalized = normalizeRoomQr({ ...(decoded as Record<string, unknown>), code: clean });
  return normalized ?? { v: 1, code: clean };
}

/** What a screen needs after a scan: code, role, round and motion text. */
export type HydratedRoom = {
  code: string;
  role: JoinRole;
  roundId: string;
  motion: string;
  aliases: string[];
  timer: RoomQrTimer | null;
};

export function hydrateRoom(payload: RoomQrPayload | null, fallbackRole: JoinRole = 'judge'): HydratedRoom {
  return {
    code: payload?.code ?? '',
    role: payload?.role ?? fallbackRole,
    roundId: payload?.roundId ?? (payload?.code ? `${payload.code}-R1` : ''),
    motion: payload?.motion ?? '',
    aliases: payload?.aliases ?? [],
    timer: payload?.timer ?? null,
  };
}
