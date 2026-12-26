import { Router } from 'express';
import * as matches from '../controllers/matches.controller';
import { requireAdmin, requireAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { simulateSchema } from '../validation/schemas';

export const matchesRouter = Router();

// Public: anyone can watch.
matchesRouter.get('/', matches.list);
matchesRouter.get('/:id', matches.detail);
matchesRouter.get('/:id/balls', matches.balls);

// Admin only, checked on the server: requireAuth loads the role from the DB.
matchesRouter.post('/:id/simulate', requireAuth, requireAdmin, validateBody(simulateSchema), matches.simulate);
