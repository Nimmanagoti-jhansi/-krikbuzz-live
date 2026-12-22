import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { env } from '../config/env';

/**
 * The single PrismaClient for the whole process.
 *
 * Prisma 7 talks to Postgres through a "driver adapter"; we use node-postgres (pg)
 * over Neon's POOLED connection string. One client = one connection pool, so
 * every module imports this instance instead of creating its own.
 */
/**
 * Neon's URLs say sslmode=require. pg currently treats that as verify-full
 * (check the certificate AND the hostname), but will weaken it to plain libpq
 * "require" in its next major version. Asking for verify-full explicitly keeps
 * the strongest TLS check no matter which pg version is installed.
 */
function withStrictSsl(url: string): string {
  return url.replace(/sslmode=(prefer|require|verify-ca)\b/, 'sslmode=verify-full');
}

const adapter = new PrismaPg({
  connectionString: withStrictSsl(env.DATABASE_URL),
  max: env.DB_POOL_MAX,
});

export const prisma = new PrismaClient({ adapter });

/** Re-export generated types so the rest of the code imports from one place. */
export * from '../generated/prisma/client';
