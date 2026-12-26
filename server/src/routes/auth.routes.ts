import { Router } from 'express';
import * as auth from '../controllers/auth.controller';
import { requireAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { loginSchema, signupSchema } from '../validation/schemas';

export const authRouter = Router();

authRouter.post('/signup', validateBody(signupSchema), auth.signup);
authRouter.post('/login', validateBody(loginSchema), auth.login);
authRouter.get('/me', requireAuth, auth.me);
