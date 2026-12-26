import { Router } from 'express';
import * as matches from '../controllers/matches.controller';
import * as engagement from '../controllers/engagement.controller';
import { requireAdmin, requireAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { rateLimitByIp } from '../middleware/rateLimit';
import { askSchema, chatSchema, predictionSchema, simulateSchema } from '../validation/schemas';

export const matchesRouter = Router();

/** Exported so tests can reset it. 20 questions per minute per IP protects the AI quota. */
export const askLimiter = rateLimitByIp(20, 60_000);

// Public: anyone can watch.
matchesRouter.get('/', matches.list);
matchesRouter.get('/:id', matches.detail);
matchesRouter.get('/:id/balls', matches.balls);
matchesRouter.get('/:id/leaderboard', engagement.leaderboard);
matchesRouter.get('/:id/chat', engagement.listChat);
matchesRouter.post('/:id/ask', askLimiter, validateBody(askSchema), engagement.ask);

// Signed-in fans.
matchesRouter.post('/:id/predictions', requireAuth, validateBody(predictionSchema), engagement.createPrediction);
matchesRouter.get('/:id/predictions', requireAuth, engagement.myPredictions);
matchesRouter.post('/:id/chat', requireAuth, validateBody(chatSchema), engagement.postChat);

// Admin only, checked on the server: requireAuth loads the role from the DB.
matchesRouter.post('/:id/simulate', requireAuth, requireAdmin, validateBody(simulateSchema), matches.simulate);
