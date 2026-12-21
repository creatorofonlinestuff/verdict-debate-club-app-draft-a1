// Room-code parsing and the QR payload for joining from another device.
// Accepts a bare code, /arena/CODE, or the verdictsupport:// deep link.

import QRCode from 'qrcode';

export type JoinRole = 'debater' | 'judge' | 'organiser';

export type RoomJoin = { code: string; role: JoinRole; url: string };

export const DEFAULT_ARENA_ORIGIN = 'https://verdict-debate-lab.vercel.app';

export function normalizeRoomCode(input: string): string {
  const text = String(input ?? '').trim();
  if (!text) return '';
  const deepLink = text.match(/^verdictsupport:\/\/(?:arena\/)?([^/?#]+)/i);
  if (deepLink) return sanitize(deepLink[1]);
  const path = text.match(/\/arena\/([^/?#]+)/i);
  if (path) return sanitize(path[1]);
  return sanitize(text);
}

function sanitize(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 32);
}

export function joinPayload(code: string, role: JoinRole, origin = DEFAULT_ARENA_ORIGIN): RoomJoin {
  const clean = normalizeRoomCode(code);
  return { code: clean, role, url: clean ? `${origin.replace(/\/$/, '')}/arena/${clean}` : origin };
}

export type QrMatrix = { size: number; cells: boolean[] };

/** QR modules for the join URL, rendered as a native grid (no SVG dependency). */
export function qrMatrix(text: string): QrMatrix | null {
  try {
    const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
    const size = qr.modules.size;
    const data = qr.modules.data;
    return { size, cells: Array.from({ length: size * size }, (_, index) => Boolean(data[index])) };
  } catch {
    return null;
  }
}

export function roleLabel(role: JoinRole): string {
  return role === 'judge' ? 'Adjudicator' : role === 'organiser' ? 'Organiser' : 'Debater';
}
