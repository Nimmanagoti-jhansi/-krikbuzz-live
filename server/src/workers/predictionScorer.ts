import { onDelivery } from '../events/bus';
import { getLeaderboard, scoreOver, scorePendingOvers, type OverScoreResult } from '../services/prediction.service';
import type { MatchHub } from '../realtime/hub';

/**
 * Scores predictions when an over finishes, then pushes the result and the
 * new leaderboard to everyone watching.
 *
 * An over finishes on its 6th legal ball, or early if the innings ends
 * mid-over (all out / target reached).
 */
export function startPredictionScorer(hub: MatchHub): () => void {
  const announce = async (matchId: string, result: OverScoreResult) => {
    hub.publish(matchId, { type: 'over_scored', ...result });
    if (result.scored > 0) {
      hub.publish(matchId, { type: 'leaderboard', leaderboard: await getLeaderboard(matchId) });
    }
  };

  return onDelivery('prediction-scorer', async ({ ball, overCompleted, inningsEnded }) => {
    if (!overCompleted && !inningsEnded) return;
    const result = await scoreOver(ball.matchId, ball.inningsNumber, ball.overNumber);
    if (result) await announce(ball.matchId, result);
  });
}

/** Periodic safety net (see scorePendingOvers). */
export function startPendingScoreSweep(hub: MatchHub, matchIds: string[], everyMs = 60_000): () => void {
  const run = async () => {
    for (const matchId of matchIds) {
      try {
        const results = await scorePendingOvers(matchId);
        for (const r of results) hub.publish(matchId, { type: 'over_scored', ...r });
        if (results.length) hub.publish(matchId, { type: 'leaderboard', leaderboard: await getLeaderboard(matchId) });
      } catch (err) {
        console.error('[scorer] sweep failed:', err);
      }
    }
  };
  void run();
  const timer = setInterval(() => void run(), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
