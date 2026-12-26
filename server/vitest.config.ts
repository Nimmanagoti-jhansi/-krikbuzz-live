import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { defineConfig } from 'vitest/config';

/**
 * Tests run against the Neon "test" branch (server/.env.test), never the dev DB,
 * because test helpers TRUNCATE tables.
 */
function readEnvFile(path: string): Record<string, string> {
  return existsSync(path) ? (parseEnv(readFileSync(path, 'utf8')) as Record<string, string>) : {};
}

const testEnv = readEnvFile('.env.test');
const devEnv = readEnvFile('../.env.local');

// CI or a fresh clone can provide DATABASE_URL directly instead of the file.
const testDbUrl = testEnv.DATABASE_URL ?? process.env.DATABASE_URL;
if (!testDbUrl) {
  throw new Error('No test database: create server/.env.test with DATABASE_URL (see README).');
}
// Safety net: refuse to run if the "test" URL is actually the dev database.
if (devEnv.DATABASE_URL && devEnv.DATABASE_URL === testDbUrl) {
  throw new Error('server/.env.test points at the DEV database. Refusing to run tests that wipe tables.');
}

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // GROQ_API_KEY is blanked: tests use stub AI providers and must never spend real quota.
    env: { ...testEnv, DATABASE_URL: testDbUrl, NODE_ENV: 'test', GROQ_API_KEY: '' },
    // Test files share one database, so run them one at a time.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
