import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { AuthResponse, PublicUser, Role } from '@krikbuzz/shared';
import { env } from '../config/env';
import { prisma, Prisma, type User } from '../db/prisma';
import { HttpError } from '../middleware/errors';

const BCRYPT_COST = 12;

/** What we put inside the JWT. Only the user id is trusted; the role is re-read from the DB. */
interface TokenPayload {
  sub: string;
}

export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role as Role,
    createdAt: user.createdAt.toISOString(),
  };
}

export function signToken(userId: string): string {
  const payload: TokenPayload = { sub: userId };
  return jwt.sign(payload, env.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'],
  });
}

/** Returns the user id from a valid token, or throws 401. */
export function verifyToken(token: string): string {
  try {
    // Pinning the algorithm blocks "alg: none" and algorithm-confusion attacks.
    const decoded = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
    if (typeof decoded === 'string' || typeof decoded.sub !== 'string') {
      throw new Error('Malformed token payload');
    }
    return decoded.sub;
  } catch {
    throw new HttpError(401, 'INVALID_TOKEN', 'Invalid or expired token');
  }
}

export async function signup(input: { email: string; password: string; name: string }): Promise<AuthResponse> {
  const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);
  try {
    // Role is never taken from the request: every signup is a fan.
    const user = await prisma.user.create({
      data: { email: input.email, name: input.name, passwordHash, role: 'fan' },
    });
    return { token: signToken(user.id), user: toPublicUser(user) };
  } catch (err) {
    // The unique index on email, not a prior SELECT, decides: race-safe.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new HttpError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
    }
    throw err;
  }
}

// A real bcrypt hash of a random string, compared against when the email does
// not exist, so "unknown email" and "wrong password" take the same time.
const DUMMY_HASH = bcrypt.hashSync('timing-equaliser-not-a-password', BCRYPT_COST);

export async function login(input: { email: string; password: string }): Promise<AuthResponse> {
  const user = await prisma.user.findUnique({ where: { email: input.email } });
  const ok = await bcrypt.compare(input.password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok) {
    // Same message for both cases: don't reveal which emails are registered.
    throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }
  return { token: signToken(user.id), user: toPublicUser(user) };
}
