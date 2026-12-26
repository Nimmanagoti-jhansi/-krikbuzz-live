import { z } from 'zod';

/**
 * All environment variables are validated once, at startup.
 * If something required is missing, the server refuses to boot with a clear
 * message instead of failing later in the middle of a request.
 * New variables (DATABASE_URL, JWT_SECRET, AI keys) are added in later phases.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  // Comma-separated list of browser origins allowed by CORS,
  // e.g. "http://localhost:5173,https://krikbuzz.vercel.app"
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  // Pooled Neon connection used by the running app (many short queries).
  DATABASE_URL: z.string().startsWith('postgres', 'DATABASE_URL must be a postgres:// connection string'),
  // Max connections this process opens. Small on purpose: Neon's pooler
  // multiplexes them, and the free tier limits total connections.
  DB_POOL_MAX: z.coerce.number().int().positive().default(10),
  // Signs login tokens. Must be long and random; anyone who has it can forge logins.
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('7d'),
  // Simulator: on by default, turned off in tests (tests drive balls themselves).
  SIMULATOR_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  // Milliseconds between balls. Contract: at least one ball every 3 seconds,
  // so 2500 leaves headroom for database latency.
  SIMULATOR_INTERVAL_MS: z.coerce.number().int().min(200).max(3000).default(2500),
  // Max balls returned by one GET /balls request (see ARCHITECTURE.md trade-offs).
  BALLS_PAGE_LIMIT: z.coerce.number().int().positive().default(5000),
});

export type Env = z.infer<typeof envSchema> & { corsOrigins: string[] };

function loadEnv(): Env {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    // Print every problem, then stop. Booting with bad config is worse than not booting.
    console.error('Invalid environment configuration:', z.treeifyError(parsed.error));
    throw new Error('Invalid environment configuration');
  }
  return {
    ...parsed.data,
    corsOrigins: parsed.data.CORS_ORIGINS.split(',')
      .map((o) => o.trim())
      .filter(Boolean),
  };
}

export const env = loadEnv();
