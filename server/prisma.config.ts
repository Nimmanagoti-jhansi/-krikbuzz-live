import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

/**
 * Prisma CLI configuration (migrate, generate, seed, studio).
 *
 * Prisma 7 no longer reads .env files by itself, so we load them here:
 * - NODE_ENV=test: server/.env.test (the Neon "test" branch, safe to wipe)
 * - otherwise:     server/.env, then ../.env.local (written by `neon init`)
 * In production (Render) there are no files; real env vars are used.
 * process.loadEnvFile never overrides a variable that is already set.
 */
const files = process.env.NODE_ENV === 'test' ? ['.env.test'] : ['.env', '../.env.local'];
for (const file of files) {
  if (existsSync(file)) process.loadEnvFile(file);
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    // Migrations use the DIRECT (unpooled) connection: schema changes and
    // migration locks need a real session, which a transaction pooler doesn't give.
    // Empty fallback lets `prisma generate` run where no database is configured.
    url: process.env.DATABASE_URL_UNPOOLED ?? '',
  },
});
