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
