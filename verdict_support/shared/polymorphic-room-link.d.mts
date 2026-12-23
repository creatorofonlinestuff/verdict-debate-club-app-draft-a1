// Types for shared/polymorphic-room-link.mjs (runtime is plain JS so the
// Vercel serverless layer and the browser share one verifier).

export type RoomRole = 'og' | 'oo' | 'cg' | 'co' | 'judge-chair' | 'judge-wing' | 'tab' | 'spectator';

export type RoomCapabilityPayload = {
  v: number;
  rid: string;
  role: RoomRole;
  exp: number;
  nonce: string;
};

export type RoomCapability = {
  token: string;
  path: string;
  canonicalPath: string;
  payload: RoomCapabilityPayload;
  roleAlias: string;
  headers: Record<string, string>;
};

export type ResolvedRoomPath = {
  roomId: string;
  role: RoomRole | null;
  canonical: boolean;
  canonicalPath: string;
  expiresAt?: number;
  nonce?: string;
  headers: Record<string, string>;
};

export const ROOM_ROLES: readonly RoomRole[];
export const ROLE_ALIASES: Readonly<Record<RoomRole, string>>;
export const ROLE_FAMILIES: Readonly<Record<'debater' | 'judge' | 'chair' | 'tab' | 'spectator', readonly RoomRole[]>>;
export const CAPABILITY_VERSION: number;
export const DEFAULT_TTL_MS: number;
export const MIN_SECRET_LENGTH: number;

export function sha256Bytes(bytes: Uint8Array): Uint8Array;
export function sha256Hex(value: string): string;
export function hmacSha256Hex(secret: string, message: string): string;
export function constantTimeEqual(left: string, right: string): boolean;
export function safeDecodeURIComponent(value: string): string | null;
export function capabilityAllowsRole(capabilityRole: RoomRole | string, requiredRole: 'debater' | 'judge' | 'chair' | 'tab' | 'spectator' | string): boolean;
export function base64UrlEncode(value: string | Uint8Array): string;
export function base64UrlDecode(value: string): string | null;

export function createRoomCapability(input: {
  roomId: string;
  role: RoomRole | string;
  secret: string;
  now?: number;
  expiresAt?: number;
  ttlMs?: number;
  nonce?: string;
}): RoomCapability;

export function verifyRoomCapability(token: string, secret: string, now?: number): RoomCapabilityPayload | null;

export function resolvePolymorphicRoomPath(path: string, secret: string, now?: number): ResolvedRoomPath | null;

export function buildRoomHeaders(): Record<string, string>;

export function neutralCapabilityResponse(): { status: 404; body: { error: string }; headers: Record<string, string> };
