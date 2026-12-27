import { prisma } from '../../src/db/prisma';

/**
 * Empties every table in the TEST database so each test starts clean.
 * Guarded: refuses to run unless NODE_ENV is "test".
 */
export async function resetDb(): Promise<void> {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('resetDb() may only run with NODE_ENV=test');
  }
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "InningsReport", "Commentary", "PredictionScore", "Prediction", "ChatMessage",
      "Ball", "Innings", "Match", "User", "SimulatorLease"
    RESTART IDENTITY CASCADE
  `);
}

/** Minimal valid rows, so each test only spells out what it is testing. */
export async function createMatch(id = 'test-match') {
  return prisma.match.create({
    data: { id, title: 'Test Match', teamA: 'Team A', teamB: 'Team B', venue: 'Test Ground', oversPerInnings: 5 },
  });
}

export async function createUser(email = 'fan@test.dev') {
  return prisma.user.create({
    data: { email, name: 'Test Fan', passwordHash: 'not-a-real-hash' },
  });
}

export async function createInnings(matchId: string, number = 1) {
  return prisma.innings.create({
    data: { matchId, number, gameNumber: 1, battingTeam: 'Team A', bowlingTeam: 'Team B' },
  });
}

/** A normal legal dot ball; override any field per test. */
export function ballData(matchId: string, inningsId: number, seq: number, overrides: Record<string, unknown> = {}) {
  return {
    matchId,
    inningsId,
    seq,
    inningsNumber: 1,
    overNumber: 1,
    ballInOver: 1,
    batter: 'Batter One',
    nonStriker: 'Batter Two',
    bowler: 'Bowler One',
    isLegal: true,
    inningsRuns: 0,
    inningsWickets: 0,
    inningsLegalBalls: 1,
    ...overrides,
  };
}
