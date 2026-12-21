// Browser client for the streaming debate grader. It asks for the compact
// NDJSON protocol, feeds arbitrary network chunk boundaries through the pure
// parser, and falls back to the monolithic JSON document when a runtime or
// deployment cannot stream.

import { parseGradingStream, type GradingEvent } from './grading-stream';

export type DebateGradeInput = {
  motion: string;
  response: string;
  stance?: 'proposition' | 'opposition';
  boardId?: string;
};

export type DebateGradeResult = {
  transport: 'ndjson' | 'json';
  grade: unknown;
  events: GradingEvent[];
  final: GradingEvent | null;
};

export async function gradeDebateArgument(
  input: DebateGradeInput,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal; onEvent?: (event: GradingEvent) => void } = {},
): Promise<DebateGradeResult> {
  const request = options.fetchImpl ?? fetch;
  const response = await request('/api/debate/grade', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...input, stream: true }),
    signal: options.signal,
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(result.error || 'The debate grader is unavailable.');
  }
  if (!/application\/x-ndjson/.test(response.headers.get('content-type') ?? '')) {
    const result = await response.json().catch(() => ({})) as { grade?: unknown };
    return { transport: 'json', grade: result.grade ?? null, events: [], final: null };
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('This browser cannot read the grading stream.');
  const source = reader;
  const decoder = new TextDecoder();
  async function* chunks(): AsyncGenerator<string> {
    try {
      while (true) {
        const { done, value } = await source.read();
        if (done) break;
        if (value) yield decoder.decode(value, { stream: true });
      }
    } finally {
      source.releaseLock();
    }
  }
  const events: GradingEvent[] = [];
  for await (const event of parseGradingStream(chunks())) {
    events.push(event);
    options.onEvent?.(event);
  }
  return { transport: 'ndjson', grade: null, events, final: events.at(-1) ?? null };
}
