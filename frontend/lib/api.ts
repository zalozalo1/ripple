export const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://127.0.0.1:8000';
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...options,
    credentials: 'include',
    signal: options.signal ?? AbortSignal.timeout(options.body instanceof FormData ? 120_000 : 30_000),
    headers: {
      ...(options.body && !(options.body instanceof FormData)
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...options.headers,
    },
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const detail = typeof data.detail === 'string' ? data.detail : data.detail?.[0]?.msg;
    throw new ApiError(detail || `Request failed (${response.status})`, response.status);
  }
  return response.json();
}
export function post<T>(path: string, body: unknown = {}) {
  return api<T>(path, { method: 'POST', body: JSON.stringify(body) });
}
export const attachmentUrl = (id: string, download = false) =>
  `${API}/api/attachments/${id}${download ? '?download=true' : ''}`;
export const titleFor = (c: import('./types').Conversation, uid: string) =>
  c.kind === 'group' ? c.name : c.members.find((m) => m.id !== uid)?.name || 'Conversation';
export const personFor = (c: import('./types').Conversation, uid: string) =>
  c.members.find((m) => m.id !== uid) || c.members[0];
export function clockTime(time: number) {
  return new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
export function relativeTime(time: number | null) {
  if (!time) return 'Offline';
  const mins = Math.max(1, Math.floor((Date.now() - time) / 60000));
  return mins < 60
    ? `Active ${mins}m ago`
    : mins < 1440
      ? `Active ${Math.floor(mins / 60)}h ago`
      : `Active ${Math.floor(mins / 1440)}d ago`;
}
