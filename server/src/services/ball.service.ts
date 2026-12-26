import type { Ball, Innings, Prisma } from '../db/prisma';
import { prisma } from '../db/prisma';
import { HttpError } from '../middleware/errors';
import {
  applyDelivery,
  BALLS_PER_OVER,
  formatOvers,
  nextStrike,
  overNumberForNextBall,
  type DeliveryOutcome,
} from '../cricket/scoring';
import { bowlerForOver, squadFor } from '../simulator/squads';
import { randomOutcome, type Rng } from '../simulator/outcomes';

/** Everything that happened when one ball was recorded (after COMMIT). */
export interface RecordedDelivery {
  ball: Ball;
  innings: Innings; // the innings the ball belongs to, counters AFTER the ball
  inningsEnded: null | {
    innings: Innings;
    result: string | null; // set when the game (2nd innings) ended
  };
  overCompleted: boolean;
}

type Tx = Prisma.TransactionClient;

interface LockedMatch {
  id: string;
  lastSeq: number;
  currentInnings: number;
  oversPerInnings: number;
  teamA: string;
  teamB: string;
}

/**
 * Records the next delivery of a match, atomically:
 *
 *   1. SELECT ... FOR UPDATE on the match row: concurrent callers queue here,
 *      so seq = lastSeq + 1 can never be handed out twice.
 *   2. Work out the state (innings, striker, bowler) FROM THE DATABASE, not
 *      memory, so a restarted or second server continues the same match exactly.
 *   3. Apply the outcome with the pure cricket functions.
 *   4. Insert the ball, update innings + match counters, handle innings end.
 *
 * Nothing is broadcast here. The caller publishes only after this resolves,
 * i.e. after COMMIT, so clients never see a ball that could still roll back.
 */
export async function recordNextDelivery(
  matchId: string,
  opts: { outcome?: DeliveryOutcome; rng?: Rng } = {},
): Promise<RecordedDelivery> {
  return prisma.$transaction(
    async (tx) => {
      const rows = await tx.$queryRaw<LockedMatch[]>`
        SELECT "id", "lastSeq", "currentInnings", "oversPerInnings", "teamA", "teamB"
        FROM "Match" WHERE "id" = ${matchId}
        FOR UPDATE`;
      const match = rows[0];
      if (!match) throw new HttpError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" not found`);

      const innings =
        (match.currentInnings > 0
          ? await tx.innings.findUnique({ where: { matchId_number: { matchId, number: match.currentInnings } } })
          : null) ?? (await startInnings(tx, match, 1, 1, null));

      // Who is on strike, and who bowls this over.
      const { striker, nonStriker } = await currentBatters(tx, innings);
      const overNumber = overNumberForNextBall(innings.legalBalls);
      const bowler = bowlerForOver(innings.bowlingTeam, overNumber);

      const outcome = opts.outcome ?? randomOutcome(opts.rng);
      const applied = applyDelivery(innings, outcome);
      const seq = match.lastSeq + 1;

      const ball = await tx.ball.create({
        data: {
          matchId,
          seq,
          inningsId: innings.id,
          inningsNumber: innings.number,
          overNumber: applied.overNumber,
          ballInOver: applied.ballInOver,
          batter: striker,
          nonStriker,
          bowler,
          runsBat: outcome.runsBat,
          extraType: outcome.extraType,
          extraRuns: outcome.extraRuns,
          isLegal: applied.isLegal,
          isWicket: outcome.isWicket,
          wicketKind: outcome.isWicket ? (outcome.wicketKind ?? 'bowled') : null,
          dismissedBatter: outcome.isWicket ? striker : null,
          inningsRuns: applied.after.runs,
          inningsWickets: applied.after.wickets,
          inningsLegalBalls: applied.after.legalBalls,
        },
      });

      const maxLegalBalls = match.oversPerInnings * BALLS_PER_OVER;
      const ended =
        applied.after.wickets >= 10 ||
        applied.after.legalBalls >= maxLegalBalls ||
        (innings.target !== null && applied.after.runs >= innings.target);

      const updatedInnings = await tx.innings.update({
        where: { id: innings.id },
        data: {
          ...applied.after,
          ...(ended ? { status: 'completed', endedAt: new Date() } : {}),
        },
      });

      let nextInningsNumber = innings.number;
      let result: string | null = null;
      if (ended) {
        if (innings.target === null) {
          // First innings over: the other side chases runs + 1, same game.
          const next = await startInnings(tx, match, innings.number + 1, innings.gameNumber, updatedInnings.runs + 1, innings.bowlingTeam);
          nextInningsNumber = next.number;
        } else {
          // Chase over: decide the game, then start the next game (the demo loops forever).
          result = gameResult(updatedInnings);
          const next = await startInnings(tx, match, innings.number + 1, innings.gameNumber + 1, null);
          nextInningsNumber = next.number;
        }
      }

      await tx.match.update({
        where: { id: matchId },
        data: { lastSeq: seq, currentInnings: nextInningsNumber, status: 'live' },
      });

      return {
        ball,
        innings: updatedInnings,
        inningsEnded: ended ? { innings: updatedInnings, result } : null,
        overCompleted: applied.overComplete,
      };
    },
    // Generous limits: a Neon compute waking from idle can take a few seconds.
    { maxWait: 10_000, timeout: 15_000 },
  );
}

/**
 * Creates an innings and points the match at it. In odd games teamA bats
 * first, in even games teamB, so both sides get to bat first in turn.
 */
async function startInnings(
  tx: Tx,
  match: LockedMatch,
  number: number,
  gameNumber: number,
  target: number | null,
  battingTeam?: string,
): Promise<Innings> {
  const batting = battingTeam ?? (gameNumber % 2 === 1 ? match.teamA : match.teamB);
  const bowling = batting === match.teamA ? match.teamB : match.teamA;
  const innings = await tx.innings.create({
    data: { matchId: match.id, number, gameNumber, battingTeam: batting, bowlingTeam: bowling, target },
  });
  await tx.match.update({ where: { id: match.id }, data: { currentInnings: number } });
  return innings;
}

/**
 * Striker / non-striker for the next ball, derived from the previous ball of
 * this innings (strike rotation + incoming batter after a wicket).
 */
export async function currentBatters(tx: Tx, innings: Innings): Promise<{ striker: string; nonStriker: string }> {
  const order = squadFor(innings.battingTeam);
  const last = await tx.ball.findFirst({ where: { inningsId: innings.id }, orderBy: { seq: 'desc' } });
  if (!last) return { striker: order[0]!, nonStriker: order[1]! };

  // After the Nth wicket the batter at index N+1 walks in (openers are 0 and 1).
  const incomingBatter = last.isWicket ? (order[last.inningsWickets + 1] ?? null) : null;
  return nextStrike({
    striker: last.batter,
    nonStriker: last.nonStriker,
    outcome: last,
    overComplete: last.isLegal && last.inningsLegalBalls % BALLS_PER_OVER === 0,
    incomingBatter,
  });
}

/** Result of a finished chase. */
export function gameResult(chase: Pick<Innings, 'battingTeam' | 'bowlingTeam' | 'runs' | 'wickets' | 'target' | 'legalBalls'>): string {
  const target = chase.target ?? 0;
  if (chase.runs >= target) {
    const wicketsLeft = 10 - chase.wickets;
    return `${chase.battingTeam} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'} (${formatOvers(chase.legalBalls)} overs)`;
  }
  if (chase.runs === target - 1) return 'Match tied';
  const margin = target - 1 - chase.runs;
  return `${chase.bowlingTeam} won by ${margin} run${margin === 1 ? '' : 's'}`;
}
