import type { Request, Response } from 'express';
import { bus } from '../events/bus';
import { currentUser } from '../middleware/auth';
import * as predictions from '../services/prediction.service';
import * as chat from '../services/chat.service';
import { askMatch } from '../ai/ask';
import { getMatchOrThrow } from '../services/match.service';

type MatchReq = Request<{ id: string }>;

/** POST /api/matches/:id/predictions {innings, over, bucket} */
export async function createPrediction(req: MatchReq, res: Response) {
  const prediction = await predictions.submitPrediction(currentUser(req).id, req.params.id, req.body);
  res.status(201).json({ prediction });
}

/** GET /api/matches/:id/predictions → the signed-in fan's own predictions. */
export async function myPredictions(req: MatchReq, res: Response) {
  await getMatchOrThrow(req.params.id);
  res.json({ predictions: await predictions.listUserPredictions(currentUser(req).id, req.params.id) });
}

/** GET /api/matches/:id/leaderboard */
export async function leaderboard(req: MatchReq, res: Response) {
  await getMatchOrThrow(req.params.id);
  res.json({ leaderboard: await predictions.getLeaderboard(req.params.id) });
}

/** POST /api/matches/:id/chat {text} → 201, 422 (moderation), 429 (rate limit), 503 (no verdict) */
export async function postChat(req: MatchReq, res: Response) {
  const message = await chat.postMessage(currentUser(req).id, req.params.id, req.body.text);
  bus.emit('chat', message); // stored → now broadcast
  res.status(201).json({ message });
}

/** GET /api/matches/:id/chat → recent messages. */
export async function listChat(req: MatchReq, res: Response) {
  res.json({ messages: await chat.recentMessages(req.params.id) });
}

/** POST /api/matches/:id/ask {question} → {"answer": "..."} (contract) */
export async function ask(req: MatchReq, res: Response) {
  res.json(await askMatch(req.params.id, req.body.question));
}
