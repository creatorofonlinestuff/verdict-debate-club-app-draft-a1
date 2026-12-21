// Three-tier authentication continuity:
//   1. Primary cloud auth (Supabase / Firebase) when the provider answers.
//   2. A signed local JWT cached on the device ("edge cache") so an outage
//      never signs an active user out.
//   3. A longer-lived offline cryptographic session token for a device that
//      has been offline past the cache window - read-only by policy.
//
// Everything here is pure and framework-free: the caller supplies the clock,
// the device secret and the cached token strings. Tokens are HMAC-SHA256
// signed, JWT-shaped (header.payload.signature) and never contain a password.

import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8 } from './crypto/bytes';

export type AuthTier = 'cloud' | 'cache' | 'offline' | 'none';

export type SessionClaims = {
  sub: string;
  email?: string;
  role?: string;
  displayName?: string;
};

export type SessionTokenPayload = SessionClaims & {
  tier: 'cache' | 'offline';
  iat: number;
  exp: number;
  jti: string;
};

export type TokenCheck = {
  valid: boolean;
  reason: 'ok' | 'malformed' | 'signature' | 'expired' | 'not-yet-valid';
  payload: SessionTokenPayload | null;
};

export type TierResolution = {
  tier: AuthTier;
  claims: SessionClaims | null;
  /** Human-readable state for a health indicator. */
  reason: string;
  /** True when cloud auth recovered and the cached session should be refreshed. */
  canPromote: boolean;
  /** Offline tier is read-only: submissions stay in the write-ahead queue. */
  readOnly: boolean;
};

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function base64UrlEncode(bytes: Uint8Array): string {
  let output = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index];
    const second = index + 1 < bytes.length ? bytes[index + 1] : 0;
    const third = index + 2 < bytes.length ? bytes[index + 2] : 0;
    const triplet = (first << 16) | (second << 8) | third;
    output += ALPHABET[(triplet >> 18) & 63];
    output += ALPHABET[(triplet >> 12) & 63];
    if (index + 1 < bytes.length) output += ALPHABET[(triplet >> 6) & 63];
    if (index + 2 < bytes.length) output += ALPHABET[triplet & 63];
  }
  return output;
}

export function base64UrlDecode(value: string): Uint8Array | null {
  const clean = String(value ?? '').replace(/=+$/, '');
  if (!/^[A-Za-z0-9_-]*$/.test(clean) || clean.length % 4 === 1) return null;
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const character of clean) {
    buffer = (buffer << 6) | ALPHABET.indexOf(character);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(bytes);
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index];
  return difference === 0;
}

const HEADER = base64UrlEncode(utf8(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));

function signatureFor(signingInput: string, secret: string): Uint8Array {
  return hmac(sha256, utf8(secret), utf8(signingInput));
}

export function signSessionToken(
  claims: SessionClaims,
  secret: string,
  options: { tier?: 'cache' | 'offline'; ttlSeconds?: number; now?: number; jti?: string } = {},
): string {
  if (!secret || secret.length < 16) throw new Error('A device secret of at least 16 characters is required.');
  const now = Math.floor(options.now ?? Date.now() / 1000);
  const tier = options.tier ?? 'cache';
  const ttl = Math.max(60, Math.floor(options.ttlSeconds ?? (tier === 'offline' ? 60 * 60 * 24 * 7 : 60 * 60)));
  const payload: SessionTokenPayload = {
    sub: String(claims.sub ?? '').slice(0, 120),
    email: claims.email ? String(claims.email).slice(0, 200) : undefined,
    role: claims.role ? String(claims.role).slice(0, 40) : undefined,
    displayName: claims.displayName ? String(claims.displayName).slice(0, 120) : undefined,
    tier,
    iat: now,
    exp: now + ttl,
    jti: options.jti ?? base64UrlEncode(sha256(utf8(`${claims.sub}:${now}:${tier}:${ttl}`))).slice(0, 18),
  };
  const body = base64UrlEncode(utf8(JSON.stringify(payload)));
  const signingInput = `${HEADER}.${body}`;
  return `${signingInput}.${base64UrlEncode(signatureFor(signingInput, secret))}`;
}

export function verifySessionToken(token: string, secret: string, now = Math.floor(Date.now() / 1000)): TokenCheck {
  const parts = String(token ?? '').split('.');
  if (parts.length !== 3 || !secret) return { valid: false, reason: 'malformed', payload: null };
  const [header, body, signature] = parts;
  const expected = signatureFor(`${header}.${body}`, secret);
  const provided = base64UrlDecode(signature);
  if (!provided || !constantTimeEqual(expected, provided)) return { valid: false, reason: 'signature', payload: null };
  let payload: SessionTokenPayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(body) ?? new Uint8Array())) as SessionTokenPayload;
  } catch {
    return { valid: false, reason: 'malformed', payload: null };
  }
  if (!payload || typeof payload.exp !== 'number' || typeof payload.sub !== 'string') {
    return { valid: false, reason: 'malformed', payload: null };
  }
  if (payload.exp <= now) return { valid: false, reason: 'expired', payload };
  if (payload.iat > now + 60) return { valid: false, reason: 'not-yet-valid', payload };
  return { valid: true, reason: 'ok', payload };
}

export type SessionCache = {
  read(key: string): string | null;
  write(key: string, value: string): void;
};

export const SESSION_CACHE_KEY = 'verdict-auth-cache';
export const OFFLINE_TOKEN_KEY = 'verdict-auth-offline';

/** Tier 2: persist a signed snapshot of the cloud session (never the raw token). */
export function cacheCloudSession(cache: SessionCache, claims: SessionClaims, secret: string, options: { now?: number; ttlSeconds?: number } = {}): string {
  const token = signSessionToken(claims, secret, { tier: 'cache', now: options.now, ttlSeconds: options.ttlSeconds ?? 60 * 60 * 8 });
  cache.write(SESSION_CACHE_KEY, token);
  return token;
}

/** Tier 3: a longer offline token for the same identity, used past the cache window. */
export function mintOfflineToken(cache: SessionCache, claims: SessionClaims, secret: string, options: { now?: number; ttlSeconds?: number } = {}): string {
  const token = signSessionToken(claims, secret, { tier: 'offline', now: options.now, ttlSeconds: options.ttlSeconds ?? 60 * 60 * 24 * 3 });
  cache.write(OFFLINE_TOKEN_KEY, token);
  return token;
}

export function readCachedSession(cache: SessionCache, secret: string, now = Math.floor(Date.now() / 1000)): TokenCheck {
  return verifySessionToken(cache.read(SESSION_CACHE_KEY) ?? '', secret, now);
}

export function readOfflineToken(cache: SessionCache, secret: string, now = Math.floor(Date.now() / 1000)): TokenCheck {
  return verifySessionToken(cache.read(OFFLINE_TOKEN_KEY) ?? '', secret, now);
}

/**
 * Resolve which tier serves the user right now. Cloud always wins; a cached
 * signed JWT covers a provider outage; the offline token is the last resort
 * and is read-only. Never throws - an outage must not break rendering.
 */
export function resolveAuthTier(input: {
  cloudSession: SessionClaims | null;
  cache: SessionCache;
  secret: string;
  now?: number;
}): TierResolution {
  const now = input.now ?? Math.floor(Date.now() / 1000);
  if (input.cloudSession && input.cloudSession.sub) {
    return { tier: 'cloud', claims: input.cloudSession, reason: 'Primary cloud auth is answering.', canPromote: false, readOnly: false };
  }
  let cached: TokenCheck = { valid: false, reason: 'malformed', payload: null };
  let offline: TokenCheck = { valid: false, reason: 'malformed', payload: null };
  try {
    cached = readCachedSession(input.cache, input.secret, now);
    offline = readOfflineToken(input.cache, input.secret, now);
  } catch {
    // A blocked storage API must degrade to "no session", not crash the app.
  }
  if (cached.valid && cached.payload) {
    return { tier: 'cache', claims: cached.payload, reason: 'Cloud auth is unreachable; serving the signed local session.', canPromote: true, readOnly: false };
  }
  if (offline.valid && offline.payload) {
    return { tier: 'offline', claims: offline.payload, reason: 'Offline cryptographic session: read-only until the provider returns.', canPromote: true, readOnly: true };
  }
  return { tier: 'none', claims: null, reason: 'No cloud session and no valid local token.', canPromote: false, readOnly: false };
}
