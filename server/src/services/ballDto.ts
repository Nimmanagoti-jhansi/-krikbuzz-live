import type { BallDto, ExtraType } from '@krikbuzz/shared';
import type { Ball, Innings } from '../db/prisma';
import { deliveryLabel, formatOvers, runRate } from '../cricket/scoring';

/** Innings fields a BallDto needs. */
export type InningsInfo = Pick<Innings, 'gameNumber' | 'battingTeam' | 'bowlingTeam' | 'target'>;

/** Database row → the JSON shape sent over REST and WebSocket. */
export function toBallDto(
  ball: Ball,
  innings: InningsInfo,
  commentary: { text: string; source: 'ai' | 'fallback' } | null = null,
): BallDto {
  const extraType = ball.extraType as ExtraType | null;
  return {
    seq: ball.seq,
    matchId: ball.matchId,
    inningsNumber: ball.inningsNumber,
    gameNumber: innings.gameNumber,
    battingTeam: innings.battingTeam,
    bowlingTeam: innings.bowlingTeam,
    overNumber: ball.overNumber,
    ballInOver: ball.ballInOver,
    batter: ball.batter,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    runsBat: ball.runsBat,
    extraType,
    extraRuns: ball.extraRuns,
    totalRuns: ball.runsBat + ball.extraRuns,
    isLegal: ball.isLegal,
    isWicket: ball.isWicket,
    wicketKind: ball.wicketKind,
    dismissedBatter: ball.dismissedBatter,
    score: {
      runs: ball.inningsRuns,
      wickets: ball.inningsWickets,
      legalBalls: ball.inningsLegalBalls,
      overs: formatOvers(ball.inningsLegalBalls),
      runRate: runRate(ball.inningsRuns, ball.inningsLegalBalls),
      target: innings.target,
    },
    label: deliveryLabel({ ...ball, extraType }),
    commentary: commentary?.text ?? null,
    commentarySource: commentary?.source ?? null,
    createdAt: ball.createdAt.toISOString(),
  };
}
