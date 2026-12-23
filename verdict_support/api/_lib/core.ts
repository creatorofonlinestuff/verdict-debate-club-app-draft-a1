// Shared primitives for the Vercel serverless API. Pure where possible so the
// routing and rate-limit rules are unit tested without a running function.

export type ApiRequest = {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
};

export type ApiResponse = {
  status(code: number): ApiResponse;
  json(value: unknown): void;
  setHeader(name: string, value: string): void;
  end(): void;
  /** Present on the Vercel Node runtime; absent on minimal test doubles. */
  write?(chunk: string): unknown;
};

export type Env = Record<string, string | undefined>;

export const envValue = (env: Env, name: string): string => String(env[name] ?? '').trim();

export function json(response: ApiResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  response.status(status);
  response.setHeader('content-type', 'application/json; charset=utf-8');
  response.setHeader('cache-control', headers['cache-control'] ?? 'no-store');
  response.setHeader('x-content-type-options', 'nosniff');
  for (const [name, headerValue] of Object.entries(headers)) {
    if (name !== 'cache-control') response.setHeader(name, headerValue);
  }
  response.json(value);
}

export const errorJson = (response: ApiResponse, status: number, message: string, code = ''): void =>
  json(response, status, { error: message, ...(code ? { code } : {}) });

/** True when the runtime can stream (Vercel's Node response exposes write). */
export const canStream = (response: ApiResponse): boolean => typeof response.write === 'function';

/**
 * Write newline-delimited JSON frames and close the response. Falls back to a
 * single JSON document when the runtime has no streaming writer, so callers
 * never depend on the deployment shape.
 */
export function streamJsonLines(
  response: ApiResponse,
  status: number,
  frames: string[],
  fallback: unknown,
  headers: Record<string, string> = {},
): void {
  if (!canStream(response)) { json(response, status, fallback, headers); return; }
  response.status(status);
  response.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
  response.setHeader('cache-control', headers['cache-control'] ?? 'no-store');
  response.setHeader('x-content-type-options', 'nosniff');
  response.setHeader('x-verdict-stream', 'rubric-delta-v1');
  for (const [name, value] of Object.entries(headers)) {
    if (name !== 'cache-control') response.setHeader(name, value);
  }
  for (const frame of frames) response.write!(`${frame}\n`);
  response.end();
}

export type RouteMatch = { name: string; params: Record<string, string> };

const ROUTES: { name: string; method: string; pattern: RegExp; params: string[] }[] = [
  { name: 'health', method: 'GET', pattern: /^\/api\/health$/, params: [] },
  { name: 'diagnostics-models', method: 'GET', pattern: /^\/api\/diagnostics\/models$/, params: [] },
  { name: 'boards', method: 'GET', pattern: /^\/api\/boards$/, params: [] },
  { name: 'board', method: 'GET', pattern: /^\/api\/boards\/([0-9a-zA-Z-]+)$/, params: ['id'] },
  { name: 'admin-me', method: 'GET', pattern: /^\/api\/admin\/me$/, params: [] },
  { name: 'admin-role', method: 'POST', pattern: /^\/api\/admin\/users\/([0-9a-zA-Z-]+)\/role$/, params: ['userId'] },
  { name: 'admin-audit', method: 'GET', pattern: /^\/api\/admin\/audit$/, params: [] },
  { name: 'guest-status', method: 'GET', pattern: /^\/api\/guest\/status$/, params: [] },
  { name: 'guest-start', method: 'POST', pattern: /^\/api\/guest\/start$/, params: [] },
  { name: 'auth-test-session', method: 'POST', pattern: /^\/api\/auth\/test-session$/, params: [] },
  { name: 'tests-cleanup', method: 'POST', pattern: /^\/api\/tests\/cleanup$/, params: [] },
  { name: 'club-round-ops', method: 'GET', pattern: /^\/api\/club\/rounds\/([0-9a-fA-F-]{36})\/ops$/, params: ['roundId'] },
  { name: 'appeal', method: 'POST', pattern: /^\/api\/appeal$/, params: [] },
  { name: 'engines-fingerprint', method: 'POST', pattern: /^\/api\/engines\/fingerprint$/, params: [] },
  { name: 'engines-ballot', method: 'POST', pattern: /^\/api\/engines\/ballot$/, params: [] },
  { name: 'coach-status', method: 'GET', pattern: /^\/api\/coach\/status$/, params: [] },
  { name: 'coach', method: 'POST', pattern: /^\/api\/coach$/, params: [] },
  { name: 'flow-refine', method: 'POST', pattern: /^\/api\/flow\/refine$/, params: [] },
  { name: 'debate-coach', method: 'POST', pattern: /^\/api\/debate-coach$/, params: [] },
  { name: 'motion-generate', method: 'POST', pattern: /^\/api\/motion\/generate$/, params: [] },
  { name: 'debate-grade', method: 'POST', pattern: /^\/api\/debate\/grade$/, params: [] },
  { name: 'test-draft', method: 'POST', pattern: /^\/api\/tests\/draft$/, params: [] },
];

export function normalizePath(url: string): string {
  const path = String(url ?? '').split('?')[0].split('#')[0];
  const trimmed = path.length > 1 ? path.replace(/\/+$/, '') : path;
  return trimmed || '/';
}

export function matchRoute(method: string, url: string): RouteMatch | null {
  const path = normalizePath(url);
  const verb = String(method ?? 'GET').toUpperCase();
  for (const route of ROUTES) {
    if (route.method !== verb) continue;
    const match = route.pattern.exec(path);
    if (!match) continue;
    return { name: route.name, params: Object.fromEntries(route.params.map((name, index) => [name, match[index + 1]])) };
  }
  return null;
}

export function headerValue(request: ApiRequest, name: string): string {
  const value = request.headers?.[name] ?? request.headers?.[name.toLowerCase()];
  return Array.isArray(value) ? value[0] ?? '' : String(value ?? '');
}

export function bearerToken(request: ApiRequest): string {
  const match = /^Bearer\s+(.+)$/i.exec(headerValue(request, 'authorization'));
  return match ? match[1].trim() : '';
}

export function clientIp(request: ApiRequest): string {
  const forwarded = String(headerValue(request, 'x-forwarded-for')).split(',')[0].trim();
  return (forwarded || String(headerValue(request, 'x-real-ip')).trim() || 'unknown').replace(/^::ffff:/, '').slice(0, 80);
}

// Best-effort fast-fail limiter. Serverless instances are ephemeral and scale
// horizontally, so this only sheds bursts on one warm instance; the durable
// counters live in Postgres (abuse_counters).
const buckets = new Map<string, { count: number; resetAt: number }>();

export function limitRequest(key: string, maximum: number, windowMs: number, now = Date.now()): boolean {
  const current = buckets.get(key);
  if (!current || current.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (current.count >= maximum) return false;
  current.count += 1;
  return true;
}

export function resetLimiter(): void {
  buckets.clear();
}
