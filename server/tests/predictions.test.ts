import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { prisma } from '../src/db/prisma';
import { recordNextDelivery } from '../src/services/ball.service';
import { getLeaderboard, scoreOver, scorePendingOvers } from '../src/services/prediction.service';
import type { DeliveryOutcome } from '../src/cricket/scoring';
import { resetDb } from './helpers/db';
import { signupFan } from './helpers/auth';

const app = createApp();
const dot: DeliveryOutcome = { runsBat: 0, extraType: null, extraRuns: 0, isWicket: false };
const runs = (n: number): DeliveryOutcome => ({ ...dot, runsBat: n });
const bowl = (o: DeliveryOutcome = dot) => recordNextDelivery('p', { outcome: o });

async function setup() {
  await prisma.match.create({ data: { id: 'p', title: 'P', teamA: 'Lions', teamB: 'Tigers', venue: 'V', oversPerInnings: 5 } });
}
function predict(token: string, body: object) {
  return request(app).post('/api/matches/p/predictions').set('Authorization', `Bearer ${token}`).send(body);
}

beforeEach(async () => {
  await resetDb();
  await setup();
});
afterAll(() => prisma.$disconnect());

describe('submitting predictions', () => {
  it('requires authentication', async () => {
    const res = await request(app).post('/api/matches/p/predictions').send({ innings: 1, over: 1, bucket: '0-5' });
    expect(res.status).toBe(401);
  });

  it('accepts a prediction for the upcoming over before it starts (contract body)', async () => {
    const { token } = await signupFan(app, 'a@p.dev');
    const res = await predict(token, { innings: 1, over: 1, bucket: '6-10' });
    expect(res.status).toBe(201);
    expect(res.body.prediction).toMatchObject({ innings: 1, over: 1, bucket: '6-10', result: null });
  });

  it('allows predicting the NEXT over while the current one is in progress', async () => {
    const { token } = await signupFan(app, 'a@p.dev');
    await bowl(); // over 1 has started
    expect((await predict(token, { innings: 1, over: 2, bucket: '0-5' })).status).toBe(201);
  });

  it('locks an over once its first ball is bowled', async () => {
    const { token } = await signupFan(app, 'a@p.dev');
    await bowl();
    const res = await predict(token, { innings: 1, over: 1, bucket: '0-5' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('OVER_LOCKED');
  });

  it('locks the next over as soon as a wide is bowled in it (any delivery starts the over)', async () => {
    const { token } = await signupFan(app, 'a@p.dev');
    for (let i = 0; i < 6; i++) await bowl(); // over 1 complete
    expect((await predict(token, { innings: 1, over: 2, bucket: '0-5' })).status).toBe(201); // between overs: open
    await recordNextDelivery('p', { outcome: { ...dot, extraType: 'wide', extraRuns: 1 } });
    const { token: t2 } = await signupFan(app, 'b@p.dev');
    expect((await predict(t2, { innings: 1, over: 2, bucket: '0-5' })).body.error.code).toBe('OVER_LOCKED');
  });

  it('refuses overs further ahead and the wrong innings', async () => {
    const { token } = await signupFan(app, 'a@p.dev');
    expect((await predict(token, { innings: 1, over: 3, bucket: '0-5' })).body.error.code).toBe('OVER_NOT_OPEN');
    expect((await predict(token, { innings: 2, over: 1, bucket: '0-5' })).body.error.code).toBe('WRONG_INNINGS');
  });

  it('allows one prediction per fan per over (409 on the second)', async () => {
    const { token } = await signupFan(app, 'a@p.dev');
    expect((await predict(token, { innings: 1, over: 1, bucket: '0-5' })).status).toBe(201);
    const second = await predict(token, { innings: 1, over: 1, bucket: '11+' });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('ALREADY_PREDICTED');
  });

  it('only one of several simultaneous duplicate requests succeeds', async () => {
    const { token } = await signupFan(app, 'a@p.dev');
    const results = await Promise.all(Array.from({ length: 5 }, () => predict(token, { innings: 1, over: 1, bucket: '0-5' })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
  });

  it('validates the bucket', async () => {
    const { token } = await signupFan(app, 'a@p.dev');
    expect((await predict(token, { innings: 1, over: 1, bucket: '20+' })).status).toBe(400);
  });
});

describe('scoring', () => {
  async function threeFansPredict() {
    const fans = await Promise.all([signupFan(app, 'exact@p.dev'), signupFan(app, 'adjacent@p.dev'), signupFan(app, 'wrong@p.dev')]);
    // Over 1 will score 3 (bucket 0-5): 0-5 is exact, 6-10 is the bucket next
    // to it, 11+ is two buckets away.
    await predict(fans[0].token, { innings: 1, over: 1, bucket: '0-5' });
    await predict(fans[1].token, { innings: 1, over: 1, bucket: '6-10' });
    await predict(fans[2].token, { innings: 1, over: 1, bucket: '11+' });
    for (const o of [runs(1), runs(1), runs(1), dot, dot, dot]) await bowl(o);
    return fans;
  }

  it('awards 10 for exact, 3 for adjacent, 0 for wrong', async () => {
    const fans = await threeFansPredict();
    const result = await scoreOver('p', 1, 1);
    expect(result).toMatchObject({ runs: 3, bucket: '0-5', scored: 3 });
    const byUser = Object.fromEntries((await prisma.predictionScore.findMany()).map((s) => [s.userId, s.points]));
    expect(byUser[fans[0].user.id]).toBe(10);
    expect(byUser[fans[1].user.id]).toBe(3);
    expect(byUser[fans[2].user.id]).toBe(0);
  });

  it('counts extras in the over total', async () => {
    const { token } = await signupFan(app, 'x@p.dev');
    await predict(token, { innings: 1, over: 1, bucket: '6-10' });
    await recordNextDelivery('p', { outcome: { ...dot, extraType: 'wide', extraRuns: 5 } });
    await bowl(runs(1));
    for (let i = 0; i < 5; i++) await bowl();
    expect(await scoreOver('p', 1, 1)).toMatchObject({ runs: 6, bucket: '6-10' });
  });

  it('never scores a prediction twice, even when scoring runs concurrently', async () => {
    await threeFansPredict();
    const results = await Promise.all([scoreOver('p', 1, 1), scoreOver('p', 1, 1), scoreOver('p', 1, 1)]);
    expect(results.reduce((s, r) => s + (r?.scored ?? 0), 0)).toBe(3);
    expect(await prisma.predictionScore.count()).toBe(3);
  });

  it('the sweep scores finished overs that were missed (e.g. after a crash)', async () => {
    await threeFansPredict();
    const swept = await scorePendingOvers('p');
    expect(swept).toHaveLength(1);
    expect(await scorePendingOvers('p')).toHaveLength(0); // idempotent
  });

  it('does not score an over that has not finished', async () => {
    const { token } = await signupFan(app, 'x@p.dev');
    await predict(token, { innings: 1, over: 1, bucket: '0-5' });
    await bowl();
    expect(await scorePendingOvers('p')).toHaveLength(0);
  });

  it('the live leaderboard is built from persisted scores, with shared ranks', async () => {
    const fans = await threeFansPredict();
    await scoreOver('p', 1, 1);
    const board = await getLeaderboard('p');
    expect(board.map((e) => [e.userId, e.rank, e.points, e.exact])).toEqual([
      [fans[0].user.id, 1, 10, 1],
      [fans[1].user.id, 2, 3, 0],
      [fans[2].user.id, 3, 0, 0],
    ]);
    const res = await request(app).get('/api/matches/p/leaderboard');
    expect(res.status).toBe(200);
    expect(res.body.leaderboard[0]).toMatchObject({ rank: 1, points: 10, name: 'Test Fan' });
  });

  it('a fan can see their predictions with results', async () => {
    const fans = await threeFansPredict();
    await scoreOver('p', 1, 1);
    const res = await request(app).get('/api/matches/p/predictions').set('Authorization', `Bearer ${fans[0].token}`);
    expect(res.body.predictions[0]).toMatchObject({ over: 1, bucket: '0-5', result: { points: 10, actualRuns: 3 } });
  });
});
