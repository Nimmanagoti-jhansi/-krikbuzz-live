import type { LeaderboardEntry, PredictionBucket, PredictionDto } from '@krikbuzz/shared';
import { prisma, Prisma, type Prediction, type PredictionScore } from '../db/prisma';
import { HttpError } from '../middleware/errors';
import { BALLS_PER_OVER, bucketForRuns, scorePrediction, totalRuns } from '../cricket/scoring';
import { openOverFor } from './match.service';

export function toPredictionDto(p: Prediction & { score?: PredictionScore | null }): PredictionDto {
  return {
    id: p.id,
    innings: p.inningsNumber,
    over: p.overNumber,
    bucket: p.bucket as PredictionBucket,
    createdAt: p.createdAt.toISOString(),
    result: p.score ? { points: p.score.points, actualRuns: p.score.actualRuns } : null,
  };
}

/**
 * Submit a prediction for an over that has NOT started yet.
 *
 * Locking: we take a SHARE lock on the match row. Recording a ball takes an
 * UPDATE lock on the same row, and the two conflict. So either this
 * transaction finishes first (the prediction was made before the over's first
 * ball, valid), or it waits until the ball is committed and then sees that the
 * over has started (rejected). There is no window where a prediction slips in
 * after the over began. Predictions don't block each other (share + share).
 *
 * One per fan per over: enforced by the unique index, so even two simultaneous
 * requests from the same fan can't both succeed.
 */
export async function submitPrediction(
  userId: string,
  matchId: string,
  input: { innings: number; over: number; bucket: PredictionBucket },
): Promise<PredictionDto> {
  try {
    return await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ currentInnings: number; oversPerInnings: number }[]>`
        SELECT "currentInnings", "oversPerInnings" FROM "Match" WHERE "id" = ${matchId} FOR SHARE`;
      const match = rows[0];
      if (!match) throw new HttpError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" not found`);

      // Before the very first ball there is no innings row yet: over 1 of innings 1 is open.
      const innings =
        match.currentInnings > 0
          ? await tx.innings.findUnique({ where: { matchId_number: { matchId, number: match.currentInnings } } })
          : null;
      const open = innings
        ? innings.status === 'in_progress'
          ? await openOverFor(tx, innings, match.oversPerInnings)
          : null
        : { innings: 1, over: 1 };

      if (!open) throw new HttpError(409, 'PREDICTIONS_CLOSED', 'No over is open for predictions right now');
      if (input.innings !== open.innings) {
        throw new HttpError(422, 'WRONG_INNINGS', `Predictions are open for innings ${open.innings}, over ${open.over}`, { open });
      }
      if (input.over < open.over) {
        throw new HttpError(409, 'OVER_LOCKED', `Over ${input.over} has already started; predictions are locked`, { open });
      }
      if (input.over > open.over) {
        throw new HttpError(422, 'OVER_NOT_OPEN', `Predictions are open for over ${open.over} only`, { open });
      }

      const prediction = await tx.prediction.create({
        data: { userId, matchId, inningsNumber: input.innings, overNumber: input.over, bucket: input.bucket },
      });
      return toPredictionDto(prediction);
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new HttpError(409, 'ALREADY_PREDICTED', 'You have already predicted this over');
    }
    throw err;
  }
}

export async function listUserPredictions(userId: string, matchId: string, limit = 20): Promise<PredictionDto[]> {
  const rows = await prisma.prediction.findMany({
    where: { userId, matchId },
    include: { score: true },
    orderBy: [{ inningsNumber: 'desc' }, { overNumber: 'desc' }],
    take: limit,
  });
  return rows.map(toPredictionDto);
}

export interface OverScoreResult {
  inningsNumber: number;
  overNumber: number;
  runs: number;
  bucket: PredictionBucket;
  scored: number; // predictions scored by THIS call (0 if already done)
}

/**
 * Scores every unscored prediction for a finished over. Idempotent: running it
 * twice (or from two processes at once) scores each prediction exactly once,
 * because PredictionScore.predictionId is unique and we insert with
 * skipDuplicates inside one transaction.
 * Returns null if the over was never bowled (innings ended before it): void.
 */
export async function scoreOver(matchId: string, inningsNumber: number, overNumber: number): Promise<OverScoreResult | null> {
  return prisma.$transaction(async (tx) => {
    const balls = await tx.ball.findMany({
      where: { matchId, inningsNumber, overNumber },
      select: { runsBat: true, extraRuns: true },
    });
    if (balls.length === 0) return null;

    // Every run in the over counts, extras included (it's the team's over).
    const runs = balls.reduce((sum, b) => sum + totalRuns(b), 0);
    const pending = await tx.prediction.findMany({
      where: { matchId, inningsNumber, overNumber, score: null },
      select: { id: true, userId: true, bucket: true },
    });
    let scored = 0;
    if (pending.length) {
      const result = await tx.predictionScore.createMany({
        data: pending.map((p) => ({
          predictionId: p.id,
          userId: p.userId,
          matchId,
          points: scorePrediction(p.bucket as PredictionBucket, runs),
          actualRuns: runs,
        })),
        skipDuplicates: true,
      });
      scored = result.count;
    }
    return { inningsNumber, overNumber, runs, bucket: bucketForRuns(runs), scored };
  });
}

/**
 * Safety net for crashes/restarts: scores predictions for any over that has
 * finished but was never scored (e.g. the process died between the ball
 * commit and the scorer running).
 */
export async function scorePendingOvers(matchId: string): Promise<OverScoreResult[]> {
  const groups = await prisma.prediction.groupBy({
    by: ['inningsNumber', 'overNumber'],
    where: { matchId, score: null },
  });
  const results: OverScoreResult[] = [];
  for (const g of groups) {
    const innings = await prisma.innings.findUnique({ where: { matchId_number: { matchId, number: g.inningsNumber } } });
    if (!innings) continue;
    const finished = innings.status === 'completed' || innings.legalBalls >= g.overNumber * BALLS_PER_OVER;
    if (!finished) continue;
    const r = await scoreOver(matchId, g.inningsNumber, g.overNumber);
    if (r && r.scored > 0) results.push(r);
  }
  return results;
}

/**
 * Leaderboard from PERSISTED scores only (never from memory): sum of points
 * per fan. Ties share a rank (1, 2, 2, 4).
 */
export async function getLeaderboard(matchId: string, limit = 20): Promise<LeaderboardEntry[]> {
  const totals = await prisma.predictionScore.groupBy({
    by: ['userId'],
    where: { matchId },
    _sum: { points: true },
    _count: { _all: true },
    orderBy: [{ _sum: { points: 'desc' } }, { userId: 'asc' }],
    take: limit,
  });
  if (totals.length === 0) return [];

  const userIds = totals.map((t) => t.userId);
  const [users, exacts] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }),
    prisma.predictionScore.groupBy({ by: ['userId'], where: { matchId, userId: { in: userIds }, points: 10 }, _count: { _all: true } }),
  ]);
  const names = new Map(users.map((u) => [u.id, u.name]));
  const exactBy = new Map(exacts.map((e) => [e.userId, e._count._all]));

  let rank = 0;
  let previousPoints: number | null = null;
  return totals.map((t, i) => {
    const points = t._sum.points ?? 0;
    if (points !== previousPoints) rank = i + 1;
    previousPoints = points;
    return {
      rank,
      userId: t.userId,
      name: names.get(t.userId) ?? 'Unknown fan',
      points,
      predictions: t._count._all,
      exact: exactBy.get(t.userId) ?? 0,
    };
  });
}
