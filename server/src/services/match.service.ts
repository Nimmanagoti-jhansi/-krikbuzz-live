import type { BallDto, BatterLine, BowlerLine, InningsSummary, MatchDetail, MatchSummary } from '@krikbuzz/shared';
import { DEMO_MATCH_ID } from '@krikbuzz/shared';
import { prisma, type Innings, type Match } from '../db/prisma';
import { HttpError } from '../middleware/errors';
import {
  BALLS_PER_OVER,
  economy,
  formatOvers,
  isBallFaced,
  isBowlerWicket,
  requiredRunRate,
  runRate,
  runsConcededByBowler,
  strikeRate,
} from '../cricket/scoring';
import { bowlerForOver } from '../simulator/squads';
import { currentBatters } from './ball.service';
import { toBallDto } from './ballDto';
import { latestReport } from '../ai/inningsSummary';

/** Creates the demo match on boot if it is missing (same values as the seed). */
export async function ensureDemoMatch(): Promise<void> {
  await prisma.match.upsert({
    where: { id: DEMO_MATCH_ID },
    update: {},
    create: {
      id: DEMO_MATCH_ID,
      title: 'Krikbuzz Demo Series',
      teamA: 'Deccan Falcons',
      teamB: 'Coastal Cyclones',
      venue: 'Riverside Stadium',
      oversPerInnings: 10,
    },
  });
}

export function toInningsSummary(i: Innings): InningsSummary {
  return {
    number: i.number,
    gameNumber: i.gameNumber,
    battingTeam: i.battingTeam,
    bowlingTeam: i.bowlingTeam,
    runs: i.runs,
    wickets: i.wickets,
    legalBalls: i.legalBalls,
    overs: formatOvers(i.legalBalls),
    runRate: runRate(i.runs, i.legalBalls),
    extras: i.extras,
    target: i.target,
    status: i.status,
  };
}

async function summarise(match: Match): Promise<{ summary: MatchSummary; current: Innings | null }> {
  const current =
    match.currentInnings > 0
      ? await prisma.innings.findUnique({ where: { matchId_number: { matchId: match.id, number: match.currentInnings } } })
      : null;
  // The first innings of the same game, shown as "target" context during a chase.
  const previous =
    current && current.target !== null
      ? await prisma.innings.findUnique({ where: { matchId_number: { matchId: match.id, number: current.number - 1 } } })
      : null;
  return {
    current,
    summary: {
      id: match.id,
      title: match.title,
      teamA: match.teamA,
      teamB: match.teamB,
      venue: match.venue,
      oversPerInnings: match.oversPerInnings,
      status: match.status,
      lastSeq: match.lastSeq,
      currentInnings: current ? toInningsSummary(current) : null,
      previousInnings: previous ? toInningsSummary(previous) : null,
      lastReport: await latestReport(match.id),
    },
  };
}

export async function listMatches(): Promise<MatchSummary[]> {
  const matches = await prisma.match.findMany({ orderBy: { createdAt: 'asc' } });
  return Promise.all(matches.map(async (m) => (await summarise(m)).summary));
}

export async function getMatchOrThrow(matchId: string): Promise<Match> {
  const match = await prisma.match.findUnique({ where: { id: matchId } });
  if (!match) throw new HttpError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" not found`);
  return match;
}

/** Full scoreboard: summary + batting and bowling figures for the current innings. */
export async function getMatchDetail(matchId: string): Promise<MatchDetail> {
  const match = await getMatchOrThrow(matchId);
  const { summary, current } = await summarise(match);
  if (!current) {
    return {
      ...summary,
      batters: [],
      bowlers: [],
      striker: null,
      nonStriker: null,
      currentBowler: null,
      requiredRunRate: null,
      // Before the first ball, predictions are open for over 1 of innings 1.
      openOver: { innings: 1, over: 1 },
    };
  }

  const balls = await prisma.ball.findMany({
    where: { inningsId: current.id },
    select: { batter: true, bowler: true, runsBat: true, extraType: true, extraRuns: true, isWicket: true, wicketKind: true, dismissedBatter: true, isLegal: true },
    orderBy: { seq: 'asc' },
  });

  const batters = new Map<string, BatterLine>();
  const bowlers = new Map<string, BowlerLine>();
  for (const b of balls) {
    const bat = batters.get(b.batter) ?? { name: b.batter, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, out: false };
    bat.runs += b.runsBat;
    if (isBallFaced(b.extraType)) bat.balls += 1;
    if (b.runsBat === 4) bat.fours += 1;
    if (b.runsBat === 6) bat.sixes += 1;
    batters.set(b.batter, bat);
    if (b.isWicket && b.dismissedBatter) {
      const out = batters.get(b.dismissedBatter);
      if (out) out.out = true;
    }

    const bowl = bowlers.get(b.bowler) ?? { name: b.bowler, legalBalls: 0, overs: '0.0', runs: 0, wickets: 0, economy: 0 };
    if (b.isLegal) bowl.legalBalls += 1;
    bowl.runs += runsConcededByBowler(b);
    if (b.isWicket && isBowlerWicket(b.wicketKind)) bowl.wickets += 1;
    bowlers.set(b.bowler, bowl);
  }
  for (const bat of batters.values()) bat.strikeRate = strikeRate(bat.runs, bat.balls);
  for (const bowl of bowlers.values()) {
    bowl.overs = formatOvers(bowl.legalBalls);
    bowl.economy = economy(bowl.runs, bowl.legalBalls);
  }

  const inProgress = current.status === 'in_progress';
  const { striker, nonStriker } = await currentBatters(prisma, current);

  return {
    ...summary,
    batters: [...batters.values()],
    bowlers: [...bowlers.values()],
    striker: inProgress ? striker : null,
    nonStriker: inProgress ? nonStriker : null,
    currentBowler: inProgress ? bowlerForOver(current.bowlingTeam, Math.floor(current.legalBalls / BALLS_PER_OVER) + 1) : null,
    requiredRunRate: requiredRunRate(current.target, current.runs, current.legalBalls, match.oversPerInnings * BALLS_PER_OVER),
    openOver: inProgress ? await openOverFor(prisma, current, match.oversPerInnings) : null,
  };
}

/**
 * The over fans may predict right now: the next over that has NOT started.
 * If the current over already has a delivery, that is the following over;
 * between overs it is the over about to begin. null if the innings has no
 * overs left.
 */
export async function openOverFor(
  db: Pick<typeof prisma, 'ball'>,
  innings: Pick<Innings, 'id' | 'number' | 'legalBalls'>,
  oversPerInnings: number,
): Promise<{ innings: number; over: number } | null> {
  const currentOver = Math.floor(innings.legalBalls / BALLS_PER_OVER) + 1;
  const started = await db.ball.findFirst({ where: { inningsId: innings.id, overNumber: currentOver }, select: { id: true } });
  const over = started ? currentOver + 1 : currentOver;
  return over <= oversPerInnings ? { innings: innings.number, over } : null;
}

/**
 * Balls with seq > since (and <= upTo if given), ascending, at most `limit`.
 * Used by GET /balls and by the WebSocket replay (in pages).
 */
export async function getBallsAfter(matchId: string, since: number, limit: number, upTo?: number): Promise<BallDto[]> {
  const balls = await prisma.ball.findMany({
    where: { matchId, seq: { gt: since, ...(upTo !== undefined ? { lte: upTo } : {}) } },
    orderBy: { seq: 'asc' },
    take: limit,
    include: {
      innings: { select: { gameNumber: true, battingTeam: true, bowlingTeam: true, target: true } },
      commentary: { select: { text: true, source: true } },
    },
  });
  return balls.map((b) => toBallDto(b, b.innings, b.commentary));
}
