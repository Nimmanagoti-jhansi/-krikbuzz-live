import type { Request, Response } from 'express';
import { env } from '../config/env';
import { HttpError } from '../middleware/errors';
import { sinceQuerySchema } from '../validation/schemas';
import * as matchService from '../services/match.service';
import { produceBall } from '../services/liveFeed.service';
import { toBallDto } from '../services/ballDto';

export async function list(_req: Request, res: Response) {
  res.json({ matches: await matchService.listMatches() });
}

export async function detail(req: Request<{ id: string }>, res: Response) {
  res.json({ match: await matchService.getMatchDetail(req.params.id) });
}

/** GET /api/matches/:id/balls?since=<seq> → {"balls":[...]} (contract). */
export async function balls(req: Request<{ id: string }>, res: Response) {
  const parsed = sinceQuerySchema.safeParse(req.query.since);
  if (!parsed.success) throw new HttpError(400, 'VALIDATION_ERROR', 'since must be a non-negative integer');
  const since = parsed.data;

  await matchService.getMatchOrThrow(req.params.id);
  const limit = env.BALLS_PAGE_LIMIT;
  const balls = await matchService.getBallsAfter(req.params.id, since, limit);
  // Extra fields help a client page through a very long history; "balls" is the contract.
  res.json({
    balls,
    hasMore: balls.length === limit,
    nextSince: balls.length ? balls[balls.length - 1]!.seq : since,
  });
}

/** POST /api/matches/:id/simulate (admin only): bowl N balls right now. */
export async function simulate(req: Request<{ id: string }>, res: Response) {
  const count: number = req.body.balls;
  const produced = [];
  for (let i = 0; i < count; i++) {
    const d = await produceBall(req.params.id); // same path as the simulator: lock, persist, broadcast
    produced.push(toBallDto(d.ball, d.innings));
  }
  res.status(201).json({ balls: produced });
}
