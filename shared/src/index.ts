/**
 * Shared contracts between server and client.
 * Both sides import these types so the API shape is defined in one place.
 * This file grows phase by phase; only what is used today lives here.
 */

/** GET /api/health response, fixed by the challenge contract. */
export interface HealthResponse {
  status: 'ok';
}

/** Roles enforced on the server (M1). The client never decides a role. */
export const ROLES = ['fan', 'admin'] as const;
export type Role = (typeof ROLES)[number];

/** Prediction buckets fixed by the contract (M4). */
export const PREDICTION_BUCKETS = ['0-5', '6-10', '11+'] as const;
export type PredictionBucket = (typeof PREDICTION_BUCKETS)[number];

/** The always-live match required by the challenge. */
export const DEMO_MATCH_ID = 'demo';

/** Shape of every error response the API returns. */
export interface ApiError {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}
