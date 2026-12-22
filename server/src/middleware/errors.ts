import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { ApiError } from '@krikbuzz/shared';

/**
 * An error a controller can throw on purpose, with the HTTP status to send.
 * Example: throw new HttpError(401, 'UNAUTHORIZED', 'Missing token')
 */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/** Any route nobody matched gets a JSON 404 instead of Express's HTML page. */
export const notFoundHandler: RequestHandler = (req, res) => {
  const body: ApiError = {
    error: { code: 'NOT_FOUND', message: `No route for ${req.method} ${req.path}` },
  };
  res.status(404).json(body);
};

/**
 * The single place errors turn into HTTP responses.
 * - HttpError: expected, sent with its own status.
 * - Malformed JSON body: 400.
 * - Anything else: a bug. Logged in full, and the client gets a generic 500
 *   so internal details never leak.
 */
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof HttpError) {
    const body: ApiError = { error: { code: err.code, message: err.message, details: err.details } };
    res.status(err.status).json(body);
    return;
  }

  // express.json() raises this when the request body is not valid JSON.
  if (err?.type === 'entity.parse.failed') {
    const body: ApiError = { error: { code: 'INVALID_JSON', message: 'Request body is not valid JSON' } };
    res.status(400).json(body);
    return;
  }

  console.error('Unhandled error:', err);
  const body: ApiError = { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } };
  res.status(500).json(body);
};
