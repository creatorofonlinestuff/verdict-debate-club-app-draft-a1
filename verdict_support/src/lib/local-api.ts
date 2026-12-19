export type LocalAccount = {
  id: string;
  email: string;
  display_name: string;
  role: 'student' | 'mentor' | 'club_admin';
  club_id: string | null;
  status?: 'active' | 'restricted';
  guest?: boolean;
};

export async function localApi<T>(path: string, options: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(path, {
    method: options.method ?? 'GET',
    credentials: 'same-origin',
    headers: Object.keys(headers).length ? headers : undefined,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const result = await response.json().catch(() => ({})) as { error?: string } & T;
  if (!response.ok) throw new Error(result.error || 'The request could not be completed.');
  return result;
}
