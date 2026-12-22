import { envValue, type Env } from './core.js';

// Provider adapters for the serverless AI routes. Keys stay server-side; every
// call aborts after 12s so a hanging provider cannot burn Vercel Active CPU.
// The local Node server has its own adapters in server.mjs (keep the prompt
// contracts in sync); model ranking there uses python/model_fit.py.

export type AiRequest = { systemInstruction: string; conversation: string; maxTokens?: number };
export type AiProvider = { name: string; model: string; ask: (request: AiRequest, env: Env) => Promise<string> };

// One upstream gets 4.5s, not the whole function budget: five dead providers
// must not stack into a 22s wait before the deterministic coach answers.
const AI_TIMEOUT_MS = 4_500;
const BREAKER_THRESHOLD = 1;
const BREAKER_OPEN_MS = 30_000;

type Breaker = { failures: number; openUntil: number };
const breakers = new Map<string, Breaker>();

/** Test hook: clear every open circuit. */
export function resetCircuitBreakers(): void {
  breakers.clear();
}

export function circuitBreakerState(now = Date.now()): Record<string, { failures: number; openUntil: number; open: boolean }> {
  return Object.fromEntries([...breakers.entries()].map(([name, breaker]) => [name, { ...breaker, open: breaker.openUntil > now }]));
}

const circuitOpen = (name: string, now = Date.now()): boolean => (breakers.get(name)?.openUntil ?? 0) > now;

function recordProviderFailure(name: string): void {
  const breaker = breakers.get(name) ?? { failures: 0, openUntil: 0 };
  const failures = breaker.failures + 1;
  breakers.set(name, { failures, openUntil: failures >= BREAKER_THRESHOLD ? Date.now() + BREAKER_OPEN_MS : 0 });
}

function recordProviderSuccess(name: string): void {
  breakers.delete(name);
}

async function callJson(url: string, init: RequestInit): Promise<Response> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(AI_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Provider returned HTTP ${response.status}`);
  return response;
}

async function askGemini(request: AiRequest, env: Env): Promise<string> {
  const model = envValue(env, 'GEMINI_MODEL') || 'gemini-2.5-flash';
  const maxTokens = request.maxTokens ?? 900;
  const response = await callJson(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': envValue(env, 'GEMINI_API_KEY') },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: request.conversation }] }],
      systemInstruction: { parts: [{ text: request.systemInstruction }] },
      generationConfig: { maxOutputTokens: maxTokens, thinkingConfig: { thinkingBudget: Math.min(400, Math.floor(maxTokens / 3)) } },
    }),
  });
  const result = await response.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  return (result.candidates?.[0]?.content?.parts ?? []).map(part => part.text ?? '').join('').trim();
}

async function askOpenAiCompatible(request: AiRequest, env: Env, options: { url: string; keyName: string; modelName: string }): Promise<string> {
  const response = await callJson(options.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${envValue(env, options.keyName)}` },
    body: JSON.stringify({
      model: envValue(env, options.modelName),
      messages: [{ role: 'system', content: request.systemInstruction }, { role: 'user', content: request.conversation }],
      max_tokens: request.maxTokens ?? 900,
    }),
  });
  const result = await response.json() as { choices?: { message?: { content?: string } }[] };
  return String(result.choices?.[0]?.message?.content ?? '').trim();
}

async function askAnthropic(request: AiRequest, env: Env): Promise<string> {
  const response = await callJson('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': envValue(env, 'ANTHROPIC_API_KEY'), 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: envValue(env, 'ANTHROPIC_MODEL') || 'claude-3-5-haiku-latest',
      max_tokens: request.maxTokens ?? 900,
      system: request.systemInstruction,
      messages: [{ role: 'user', content: request.conversation }],
    }),
  });
  const result = await response.json() as { content?: { type?: string; text?: string }[] };
  return (result.content ?? []).map(part => part.type === 'text' ? part.text ?? '' : '').join('').trim();
}

export function configuredAiProviders(env: Env): AiProvider[] {
  const providers: AiProvider[] = [];
  if (envValue(env, 'GEMINI_API_KEY')) providers.push({ name: 'Gemini', model: envValue(env, 'GEMINI_MODEL') || 'gemini-2.5-flash', ask: askGemini });
  if (envValue(env, 'OPENAI_API_KEY')) providers.push({ name: 'OpenAI', model: envValue(env, 'OPENAI_MODEL') || 'gpt-4o-mini', ask: (request, inner) => askOpenAiCompatible(request, inner, { url: 'https://api.openai.com/v1/chat/completions', keyName: 'OPENAI_API_KEY', modelName: 'OPENAI_MODEL' }) });
  if (envValue(env, 'ANTHROPIC_API_KEY')) providers.push({ name: 'Anthropic', model: envValue(env, 'ANTHROPIC_MODEL') || 'claude-3-5-haiku-latest', ask: askAnthropic });
  if (envValue(env, 'MISTRAL_API_KEY')) providers.push({ name: 'Mistral', model: envValue(env, 'MISTRAL_MODEL') || 'mistral-small-latest', ask: (request, inner) => askOpenAiCompatible(request, inner, { url: 'https://api.mistral.ai/v1/chat/completions', keyName: 'MISTRAL_API_KEY', modelName: 'MISTRAL_MODEL' }) });
  if (envValue(env, 'OPENROUTER_API_KEY')) providers.push({ name: 'OpenRouter', model: envValue(env, 'OPENROUTER_MODEL') || 'openai/gpt-4o-mini', ask: (request, inner) => askOpenAiCompatible(request, inner, { url: 'https://openrouter.ai/api/v1/chat/completions', keyName: 'OPENROUTER_API_KEY', modelName: 'OPENROUTER_MODEL' }) });
  return providers;
}

export async function askAi(request: AiRequest, env: Env): Promise<{ reply: string; provider: string }> {
  const providers = configuredAiProviders(env);
  if (!providers.length) {
    throw Object.assign(new Error('The AI service is not configured on this deployment. Add GEMINI_API_KEY (or another provider key) to the environment.'), { status: 503 });
  }
  const failures: string[] = [];
  for (const provider of providers) {
    if (circuitOpen(provider.name)) { failures.push(`${provider.name}: circuit open`); continue; }
    try {
      const reply = await provider.ask(request, env);
      if (reply) { recordProviderSuccess(provider.name); return { reply, provider: provider.name }; }
      failures.push(`${provider.name}: empty reply`);
      recordProviderFailure(provider.name);
    } catch (error) {
      failures.push(`${provider.name}: ${error instanceof Error ? error.message.slice(0, 80) : 'error'}`);
      recordProviderFailure(provider.name);
    }
  }
  throw Object.assign(new Error(`No AI provider returned a reply. ${failures.join('; ')}`), { status: 502 });
}

export function extractJsonObject(text: string): unknown {
  const raw = String(text ?? '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
}
