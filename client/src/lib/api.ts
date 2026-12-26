import type {
  AskResponse,
  AuthResponse,
  BallDto,
  ChatMessageDto,
  LeaderboardEntry,
  MatchDetail,
  MatchSummary,
  PredictionBucket,
  PredictionDto,
  PublicUser,
} from '@krikbuzz/shared';
import { API_URL } from './config';

/** An error response from the API, with its HTTP status and machine-readable code. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const TOKEN_KEY = 'krikbuzz.token';
export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (t: string) => localStorage.setItem(TOKEN_KEY, t),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

/** fetch wrapper: JSON in/out, Bearer token, errors turned into ApiError. */
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = tokenStore.get();
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach the server. Check your connection.');
  }
  const body = (await res.json().catch(() => null)) as { error?: { code: string; message: string; details?: unknown } } | null;
  if (!res.ok) {
    throw new ApiError(res.status, body?.error?.code ?? 'HTTP_ERROR', body?.error?.message ?? `Request failed (${res.status})`, body?.error?.details);
  }
  return body as T;
}

const post = <T>(path: string, data: unknown) => request<T>(path, { method: 'POST', body: JSON.stringify(data) });

export const api = {
  signup: (email: string, password: string, name: string) => post<AuthResponse>('/api/auth/signup', { email, password, name }),
  login: (email: string, password: string) => post<AuthResponse>('/api/auth/login', { email, password }),
  me: () => request<{ user: PublicUser }>('/api/auth/me'),

  matches: () => request<{ matches: MatchSummary[] }>('/api/matches'),
  match: (id: string) => request<{ match: MatchDetail }>(`/api/matches/${encodeURIComponent(id)}`),
  balls: (id: string, since: number) => request<{ balls: BallDto[] }>(`/api/matches/${encodeURIComponent(id)}/balls?since=${since}`),

  predict: (id: string, innings: number, over: number, bucket: PredictionBucket) =>
    post<{ prediction: PredictionDto }>(`/api/matches/${encodeURIComponent(id)}/predictions`, { innings, over, bucket }),
  myPredictions: (id: string) => request<{ predictions: PredictionDto[] }>(`/api/matches/${encodeURIComponent(id)}/predictions`),
  leaderboard: (id: string) => request<{ leaderboard: LeaderboardEntry[] }>(`/api/matches/${encodeURIComponent(id)}/leaderboard`),

  chat: (id: string) => request<{ messages: ChatMessageDto[] }>(`/api/matches/${encodeURIComponent(id)}/chat`),
  sendChat: (id: string, text: string) => post<{ message: ChatMessageDto }>(`/api/matches/${encodeURIComponent(id)}/chat`, { text }),

  ask: (id: string, question: string) => post<AskResponse>(`/api/matches/${encodeURIComponent(id)}/ask`, { question }),

  /** Admin only (enforced by the server). */
  simulate: (id: string, balls: number) => post<{ balls: BallDto[] }>(`/api/matches/${encodeURIComponent(id)}/simulate`, { balls }),
};
