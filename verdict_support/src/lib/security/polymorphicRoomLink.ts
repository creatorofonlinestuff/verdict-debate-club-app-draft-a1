// Polymorphic capability room links (browser facade).
//
//   /chamber/<decoy-motion-slug>/<token>/<role-alias>
//   /session/<decoy-words>/<token>
//
// token = base64url({ v, rid, role, exp, nonce }) + "." + HMAC-SHA256(secret, payload)
//
// One implementation lives in shared/polymorphic-room-link.mjs (plain JS, zero
// imports) so the Vercel serverless resolver and this browser module verify
// links identically. Canonical /room/:id paths stay resolvable for backward
// compatibility; every resolved route sends Referrer-Policy: no-referrer and
// Cache-Control: no-store.

export {
  ROOM_ROLES,
  ROLE_ALIASES,
  ROLE_FAMILIES,
  CAPABILITY_VERSION,
  DEFAULT_TTL_MS,
  MIN_SECRET_LENGTH,
  createRoomCapability,
  verifyRoomCapability,
  resolvePolymorphicRoomPath,
  buildRoomHeaders,
  neutralCapabilityResponse,
  capabilityAllowsRole,
  constantTimeEqual,
  safeDecodeURIComponent,
  sha256Hex,
  sha256Bytes,
  hmacSha256Hex,
  base64UrlEncode,
  base64UrlDecode,
} from '../../../shared/polymorphic-room-link.mjs';

export type {
  RoomRole,
  RoomCapability,
  RoomCapabilityPayload,
  ResolvedRoomPath,
} from '../../../shared/polymorphic-room-link.mjs';
