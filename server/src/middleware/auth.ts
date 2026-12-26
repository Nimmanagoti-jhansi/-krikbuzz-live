import type { RequestHandler } from 'express';
import type { Role } from '@krikbuzz/shared';
import { prisma } from '../db/prisma';
import { verifyToken } from '../services/auth.service';
import { HttpError } from './errors';

/** The authenticated user attached to req by requireAuth. */
export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: Role;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

/** Pulls the token out of "Authorization: Bearer <token>". */
export function extractBearer(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : null;
}

/**
 * Requires a valid Bearer token. The role is loaded from the DATABASE on every
 * request, never trusted from the token or the client, so demoting a user or
 * deleting an account takes effect immediately.
 */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const token = extractBearer(req.headers.authorization);
  if (!token) throw new HttpError(401, 'UNAUTHORIZED', 'Missing Bearer token');

  const userId = verifyToken(token);
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true, role: true },
  });
  if (!user) throw new HttpError(401, 'UNAUTHORIZED', 'User no longer exists');

  req.user = { ...user, role: user.role as Role };
  next();
};

/** Use after requireAuth. Authenticated but not admin → 403 (not 401). */
export const requireAdmin: RequestHandler = (req, _res, next) => {
  if (req.user?.role !== 'admin') {
    throw new HttpError(403, 'FORBIDDEN', 'Admin role required');
  }
  next();
};

/** Helper for controllers behind requireAuth. */
export function currentUser(req: Express.Request): AuthUser {
  if (!req.user) throw new HttpError(401, 'UNAUTHORIZED', 'Not authenticated');
  return req.user;
}
