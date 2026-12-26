import type { RequestHandler } from 'express';
import { SlidingWindowLimiter } from '../services/rateLimiter';
import { HttpError } from './errors';

/** Per-IP limit for public endpoints that cost money (AI calls) or are brute-force targets. */
export function rateLimitByIp(limit: number, windowMs: number, code = 'RATE_LIMITED'): RequestHandler & { limiter: SlidingWindowLimiter } {
  const limiter = new SlidingWindowLimiter(limit, windowMs);
  const handler: RequestHandler = (req, res, next) => {
    const result = limiter.hit(req.ip ?? 'unknown');
    if (!result.allowed) {
      res.setHeader('Retry-After', Math.ceil(result.retryAfterMs / 1000));
      throw new HttpError(429, code, 'Too many requests, please slow down', { retryAfterMs: result.retryAfterMs });
    }
    next();
  };
  return Object.assign(handler, { limiter });
}
