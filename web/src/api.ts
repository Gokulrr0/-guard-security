import type {
  ConfigEnvelope,
  GuildConfig,
  GuildMetadata,
  LockdownState,
  ManagedGuild,
  OverviewResponse,
  PaginatedCases,
  PaginatedLogs,
  QuarantineRecord,
  SessionView,
} from './types';

export class ApiError extends Error {
  readonly status: number;
  readonly details?: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  csrfToken?: string;
  signal?: AbortSignal;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && options.csrfToken) headers['x-csrf-token'] = options.csrfToken;

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError(0, 'Could not reach the Guard server. Check your connection and try again.');
  }

  const text = await response.text();
  let parsed: unknown = null;
  if (text.trim()) {
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new ApiError(
        response.status,
        response.ok
          ? 'The server returned a malformed response.'
          : `The server returned an unexpected error (HTTP ${response.status}).`,
      );
    }
  }

  if (!response.ok) {
    const payload = isRecord(parsed) ? parsed : {};
    const message =
      typeof payload.error === 'string' && payload.error.trim()
        ? payload.error
        : `Request failed (HTTP ${response.status}).`;
    if (response.status === 401 && !path.startsWith('/api/auth/') && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('guard:session-expired'));
    }
    throw new ApiError(response.status, message, payload.details);
  }

  return parsed as T;
}

export function buildQuery(params: Record<string, string | number | null | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined) continue;
    const str = String(value).trim();
    if (str) query.set(key, str);
  }
  const result = query.toString();
  return result ? `?${result}` : '';
}

const guildPath = (guildId: string) => `/api/guilds/${encodeURIComponent(guildId)}`;

export const api = {
  loginUrl: '/api/auth/login',

  getMe: (signal?: AbortSignal) => apiRequest<SessionView>('/api/auth/me', { signal }),

  logout: (csrfToken?: string) =>
    apiRequest<{ ok?: boolean }>('/api/auth/logout', { method: 'POST', csrfToken }),

  getGuilds: (signal?: AbortSignal) =>
    apiRequest<{ guilds: ManagedGuild[]; inviteUrl: string }>('/api/guilds', { signal }),

  getOverview: (guildId: string, signal?: AbortSignal) =>
    apiRequest<OverviewResponse>(`${guildPath(guildId)}/overview`, { signal }),

  getMetadata: (guildId: string, signal?: AbortSignal) =>
    apiRequest<GuildMetadata>(`${guildPath(guildId)}/metadata`, { signal }),

  getConfig: (guildId: string, signal?: AbortSignal) =>
    apiRequest<ConfigEnvelope>(`${guildPath(guildId)}/config`, { signal }),

  saveConfig: (guildId: string, config: GuildConfig, version: number, csrfToken?: string) =>
    apiRequest<ConfigEnvelope>(`${guildPath(guildId)}/config`, {
      method: 'PUT',
      body: { config, version },
      csrfToken,
    }),

  getLogs: (
    guildId: string,
    filters: { limit?: number; offset?: number; category?: string; severity?: string; search?: string },
    signal?: AbortSignal,
  ) =>
    apiRequest<PaginatedLogs>(`${guildPath(guildId)}/logs${buildQuery(filters)}`, { signal }),

  getCases: (
    guildId: string,
    filters: { limit?: number; offset?: number; action?: string; search?: string },
    signal?: AbortSignal,
  ) =>
    apiRequest<PaginatedCases>(`${guildPath(guildId)}/cases${buildQuery(filters)}`, { signal }),

  revokeCase: (guildId: string, caseId: number, csrfToken?: string) =>
    apiRequest<{ ok: true }>(`${guildPath(guildId)}/cases/${encodeURIComponent(String(caseId))}/revoke`, {
      method: 'POST',
      csrfToken,
    }),

  setLockdown: (
    guildId: string,
    payload: { enabled: boolean; minutes?: number; reason?: string },
    csrfToken?: string,
  ) =>
    apiRequest<{ lockdown: LockdownState }>(`${guildPath(guildId)}/lockdown`, {
      method: 'POST',
      body: payload,
      csrfToken,
    }),

  testAlert: (guildId: string, csrfToken?: string) =>
    apiRequest<{ ok: true }>(`${guildPath(guildId)}/test-alert`, { method: 'POST', csrfToken }),

  getQuarantines: (guildId: string, signal?: AbortSignal) =>
    apiRequest<{ items: QuarantineRecord[] }>(`${guildPath(guildId)}/quarantines`, { signal }),

  releaseQuarantine: (guildId: string, userId: string, csrfToken?: string) =>
    apiRequest<{ ok: true }>(
      `${guildPath(guildId)}/quarantines/${encodeURIComponent(userId)}/release`,
      { method: 'POST', csrfToken },
    ),

  eventsUrl: (guildId: string) => `${guildPath(guildId)}/events`,
};

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something went wrong. Please try again.';
}
