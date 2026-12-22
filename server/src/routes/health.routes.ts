import { Router } from 'express';
import type { HealthResponse } from '@krikbuzz/shared';

export const healthRouter = Router();

/**
 * GET /api/health → {"status":"ok"} (exact shape required by the contract).
 * Render's health check and the uptime pinger both call this.
 */
healthRouter.get('/', (_req, res) => {
  const body: HealthResponse = { status: 'ok' };
  res.json(body);
});
