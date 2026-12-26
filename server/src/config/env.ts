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

  // ---- AI (any OpenAI-compatible API; Groq by default). Optional: without a key
  // commentary uses fallback lines, Ask uses template wording, and chat
  // moderation fails CLOSED (messages are refused, never posted unmoderated).
  GROQ_API_KEY: z.string().optional().default(''),
  AI_BASE_URL: z.string().url().default('https://api.groq.com/openai/v1'),
  AI_TIMEOUT_MS: z.coerce.number().int().positive().default(6000),
  // Comma-separated model fallback chains, tried in order.
  AI_MODELS_COMMENTARY: z.string().default('openai/gpt-oss-20b,qwen/qwen3.8-27b'),
  AI_MODELS_MODERATION: z.string().default('openai/gpt-oss-safeguard-20b,qwen/qwen3.8-27b'),
  AI_MODELS_ASK: z.string().default('openai/gpt-oss-120b,openai/gpt-oss-20b'),
  // Commentary AI budget (token bucket). The free tier allows ~100 requests per
  // model per day, so AI lines are rationed; every other ball gets a fallback line.
  AI_COMMENTARY_BURST: z.coerce.number().int().min(0).default(20),
  AI_COMMENTARY_PER_HOUR: z.coerce.number().min(0).default(8),

  // Render's free tier sleeps after ~15 min without inbound HTTP traffic, which
  // would stop the always-live simulator. If set (to this service's own public
  // /api/health URL), the server pings it every 10 minutes to stay awake.
  KEEPALIVE_URL: z.string().url().optional(),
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
    corsOrigins: parseOrigins(parsed.data.CORS_ORIGINS),
  };
}

/**
 * "https://a.app/, 'http://localhost:5173'" → ["https://a.app", "http://localhost:5173"].
 * Browsers send the Origin header without a trailing slash, so a pasted
 * "https://site.app/" would otherwise never match.
 */
export function parseOrigins(raw: string): string[] {
  return raw
    .split(',')
    .map((o) => o.trim().replace(/^["']|["']$/g, '').replace(/\/+$/, ''))
    .filter(Boolean);
}

export const env = loadEnv();
