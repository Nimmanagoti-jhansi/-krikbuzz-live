import type { Request, Response } from 'express';
import * as authService from '../services/auth.service';
import { currentUser } from '../middleware/auth';

/** Controllers only translate HTTP <-> service calls. Body is already validated. */

export async function signup(req: Request, res: Response) {
  const result = await authService.signup(req.body);
  res.status(201).json(result);
}

export async function login(req: Request, res: Response) {
  const result = await authService.login(req.body);
  res.status(200).json(result);
}

export function me(req: Request, res: Response) {
  res.json({ user: currentUser(req) });
}
