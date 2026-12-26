import type { RequestHandler } from 'express';
import { z } from 'zod';
import { HttpError } from './errors';

/**
 * Validates req.body against a Zod schema and replaces it with the parsed
 * (trimmed, typed) value. Invalid input → 400 with per-field messages.
 */
export function validateBody<T extends z.ZodType>(schema: T): RequestHandler {
  return (req, _res, next) => {
    const result = schema.safeParse(req.body ?? {});
    if (!result.success) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid request body', z.flattenError(result.error).fieldErrors);
    }
    req.body = result.data;
    next();
  };
}
