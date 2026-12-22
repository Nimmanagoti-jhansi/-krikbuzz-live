import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/db/prisma';
import { ballData, createInnings, createMatch, createUser, resetDb } from './helpers/db';

/**
 * These tests prove the DATABASE enforces the rules, not just our code.
 * They run against the Neon "test" branch.
 */
beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

describe('Ball sequence numbers', () => {
  it('rejects a duplicate seq within the same match', async () => {
    const match = await createMatch();
    const innings = await createInnings(match.id);
    await prisma.ball.create({ data: ballData(match.id, innings.id, 1) });

    await expect(prisma.ball.create({ data: ballData(match.id, innings.id, 1) })).rejects.toThrow(/Unique constraint/i);
  });

  it('allows the same seq in two different matches', async () => {
    const a = await createMatch('match-a');
    const b = await createMatch('match-b');
    const ia = await createInnings(a.id);
    const ib = await createInnings(b.id);

    await prisma.ball.create({ data: ballData(a.id, ia.id, 1) });
    await expect(prisma.ball.create({ data: ballData(b.id, ib.id, 1) })).resolves.toBeDefined();
  });

  it('rejects seq below 1', async () => {
    const match = await createMatch();
    const innings = await createInnings(match.id);
    await expect(prisma.ball.create({ data: ballData(match.id, innings.id, 0) })).rejects.toThrow(/Ball_seq_check/);
  });
});

describe('Ball cricket rules', () => {
  it('rejects a wide marked as a legal delivery', async () => {
    const match = await createMatch();
    const innings = await createInnings(match.id);
    const wideButLegal = ballData(match.id, innings.id, 1, { extraType: 'wide', extraRuns: 1, isLegal: true });
    await expect(prisma.ball.create({ data: wideButLegal })).rejects.toThrow(/Ball_legality_check/);
  });

  it('rejects a no-ball without the 1-run penalty', async () => {
    const match = await createMatch();
    const innings = await createInnings(match.id);
    const freeNoBall = ballData(match.id, innings.id, 1, { extraType: 'no_ball', extraRuns: 0, isLegal: false });
    await expect(prisma.ball.create({ data: freeNoBall })).rejects.toThrow(/Ball_penalty_check/);
  });

  it('accepts a correct wide and a correct leg-bye', async () => {
    const match = await createMatch();
    const innings = await createInnings(match.id);
    await prisma.ball.create({ data: ballData(match.id, innings.id, 1, { extraType: 'wide', extraRuns: 1, isLegal: false, ballInOver: 0 }) });
    await prisma.ball.create({ data: ballData(match.id, innings.id, 2, { extraType: 'leg_bye', extraRuns: 2, isLegal: true }) });
    expect(await prisma.ball.count()).toBe(2);
  });

  it('rejects more than 10 wickets in an innings', async () => {
    const match = await createMatch();
    await expect(
      prisma.innings.create({
        data: { matchId: match.id, number: 1, gameNumber: 1, battingTeam: 'A', bowlingTeam: 'B', wickets: 11 },
      }),
    ).rejects.toThrow(/Innings_counters_check/);
  });
});

describe('Predictions', () => {
  it('allows only one prediction per fan per over (database unique constraint)', async () => {
    const match = await createMatch();
    const user = await createUser();
    const data = { userId: user.id, matchId: match.id, inningsNumber: 1, overNumber: 5, bucket: '6-10' };

    await prisma.prediction.create({ data });
    await expect(prisma.prediction.create({ data: { ...data, bucket: '11+' } })).rejects.toThrow(/Unique constraint/i);
  });

  it('still blocks the duplicate when two requests race concurrently', async () => {
    const match = await createMatch();
    const user = await createUser();
    const data = { userId: user.id, matchId: match.id, inningsNumber: 1, overNumber: 3, bucket: '0-5' };

    // Fire 5 inserts at the same moment; exactly one may win.
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => prisma.prediction.create({ data })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await prisma.prediction.count()).toBe(1);
  });

  it('rejects a bucket outside 0-5 / 6-10 / 11+', async () => {
    const match = await createMatch();
    const user = await createUser();
    await expect(
      prisma.prediction.create({
        data: { userId: user.id, matchId: match.id, inningsNumber: 1, overNumber: 1, bucket: '99' },
      }),
    ).rejects.toThrow(/Prediction_bucket_check/);
  });
});

describe('Prediction scores', () => {
  async function makePrediction() {
    const match = await createMatch();
    const user = await createUser();
    const prediction = await prisma.prediction.create({
      data: { userId: user.id, matchId: match.id, inningsNumber: 1, overNumber: 1, bucket: '6-10' },
    });
    return { match, user, prediction };
  }

  it('scores a prediction at most once', async () => {
    const { match, user, prediction } = await makePrediction();
    const score = { predictionId: prediction.id, userId: user.id, matchId: match.id, points: 10, actualRuns: 8 };

    await prisma.predictionScore.create({ data: score });
    await expect(prisma.predictionScore.create({ data: score })).rejects.toThrow(/Unique constraint/i);
  });

  it('rejects points other than 0, 3 or 10', async () => {
    const { match, user, prediction } = await makePrediction();
    await expect(
      prisma.predictionScore.create({
        data: { predictionId: prediction.id, userId: user.id, matchId: match.id, points: 7, actualRuns: 8 },
      }),
    ).rejects.toThrow(/PredictionScore_points_check/);
  });
});

describe('Users and chat', () => {
  it('rejects a duplicate email', async () => {
    await createUser('same@test.dev');
    await expect(createUser('same@test.dev')).rejects.toThrow(/Unique constraint/i);
  });

  it('defaults new users to the fan role', async () => {
    const user = await createUser();
    expect(user.role).toBe('fan');
  });

  it('rejects an empty (whitespace-only) chat message', async () => {
    const match = await createMatch();
    const user = await createUser();
    await expect(
      prisma.chatMessage.create({ data: { matchId: match.id, userId: user.id, text: '   ' } }),
    ).rejects.toThrow(/ChatMessage_text_check/);
  });
});
