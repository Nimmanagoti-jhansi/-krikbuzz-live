import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { prisma } from '../src/db/prisma';
import { createApp } from '../src/app';
import { recordNextDelivery } from '../src/services/ball.service';
import { getMatchDetail } from '../src/services/match.service';
import type { DeliveryOutcome } from '../src/cricket/scoring';
import { squadFor } from '../src/simulator/squads';
import { resetDb } from './helpers/db';

const dot: DeliveryOutcome = { runsBat: 0, extraType: null, extraRuns: 0, isWicket: false };
const single: DeliveryOutcome = { ...dot, runsBat: 1 };
const wide: DeliveryOutcome = { ...dot, extraType: 'wide', extraRuns: 1 };
const wicket: DeliveryOutcome = { ...dot, isWicket: true, wicketKind: 'bowled' };

async function match(oversPerInnings = 5, id = 'm1') {
  return prisma.match.create({
    data: { id, title: 'T', teamA: 'Lions', teamB: 'Tigers', venue: 'V', oversPerInnings },
  });
}
const bowl = (outcome: DeliveryOutcome, id = 'm1') => recordNextDelivery(id, { outcome });

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

describe('sequence numbers', () => {
  it('starts at 1 and increases by 1 per ball, stored on the match', async () => {
    await match();
    for (let i = 0; i < 3; i++) await bowl(dot);
    const seqs = (await prisma.ball.findMany({ orderBy: { seq: 'asc' } })).map((b) => b.seq);
    expect(seqs).toEqual([1, 2, 3]);
    expect((await prisma.match.findUniqueOrThrow({ where: { id: 'm1' } })).lastSeq).toBe(3);
  });

  it('never hands out the same seq to concurrent writers (row lock)', async () => {
    await match(20);
    // 12 transactions at once, bypassing the in-process queue on purpose.
    const results = await Promise.all(Array.from({ length: 12 }, () => bowl(dot)));
    const seqs = results.map((r) => r.ball.seq).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    const innings = await prisma.innings.findFirstOrThrow({ where: { matchId: 'm1', number: 1 } });
    expect(innings.legalBalls).toBe(12); // no lost updates either
  });

  it('keeps separate sequences per match', async () => {
    await match(5, 'a');
    await match(5, 'b');
    await bowl(dot, 'a');
    await bowl(dot, 'a');
    const b = await bowl(dot, 'b');
    expect(b.ball.seq).toBe(1);
  });
});

describe('scoreboard on every ball', () => {
  it('stores the post-ball score; wides do not advance the over', async () => {
    await match();
    await bowl(single);
    const w = await bowl(wide);
    expect(w.ball).toMatchObject({ isLegal: false, ballInOver: 1, inningsRuns: 2, inningsLegalBalls: 1 });
    const four = await bowl({ ...dot, runsBat: 4 });
    expect(four.ball).toMatchObject({ ballInOver: 2, inningsRuns: 6, inningsLegalBalls: 2 });
    expect(four.innings).toMatchObject({ runs: 6, legalBalls: 2, extras: 1, wickets: 0 });
  });
});

describe('players', () => {
  it('rotates strike on a single and brings in the next batter after a wicket', async () => {
    await match();
    const order = squadFor('Lions');
    const first = await bowl(single);
    expect(first.ball.batter).toBe(order[0]);
    const second = await bowl(wicket);
    expect(second.ball.batter).toBe(order[1]); // swapped after the single
    expect(second.ball.dismissedBatter).toBe(order[1]);
    const third = await bowl(dot);
    expect(third.ball.batter).toBe(order[2]); // new batter on strike
    expect(third.ball.nonStriker).toBe(order[0]);
  });

  it('changes bowler every over and swaps strike at the end of the over', async () => {
    await match();
    const balls = [];
    for (let i = 0; i < 7; i++) balls.push((await bowl(dot)).ball);
    expect(balls[5]!.bowler).toBe(balls[0]!.bowler);
    expect(balls[6]!.bowler).not.toBe(balls[5]!.bowler);
    expect(balls[6]!.batter).toBe(balls[5]!.nonStriker);
    expect(balls[6]!.overNumber).toBe(2);
  });
});

describe('innings and game transitions', () => {
  it('ends the innings after the last over and starts the chase with target = runs + 1', async () => {
    await match(1);
    await bowl({ ...dot, runsBat: 4 });
    for (let i = 0; i < 4; i++) await bowl(dot);
    const last = await bowl(dot);
    expect(last.inningsEnded?.innings).toMatchObject({ number: 1, runs: 4, status: 'completed' });

    const m = await prisma.match.findUniqueOrThrow({ where: { id: 'm1' } });
    expect(m.currentInnings).toBe(2);
    const chase = await prisma.innings.findFirstOrThrow({ where: { matchId: 'm1', number: 2 } });
    expect(chase).toMatchObject({ battingTeam: 'Tigers', bowlingTeam: 'Lions', target: 5, gameNumber: 1 });
  });

  it('ends the chase when the target is reached, reports the result, and starts the next game', async () => {
    await match(1);
    for (let i = 0; i < 6; i++) await bowl(dot); // first innings 0/0, target 1
    const winning = await bowl(single);
    expect(winning.ball.inningsNumber).toBe(2);
    expect(winning.inningsEnded?.result).toBe('Tigers won by 10 wickets (0.1 overs)');

    const next = await prisma.innings.findFirstOrThrow({ where: { matchId: 'm1', number: 3 } });
    expect(next).toMatchObject({ gameNumber: 2, battingTeam: 'Tigers', target: null }); // even game: teamB bats first
    const nextBall = await bowl(dot);
    expect(nextBall.ball.inningsNumber).toBe(3);
  });

  it('ends the innings at 10 wickets', async () => {
    await match(5);
    let last;
    for (let i = 0; i < 10; i++) last = await bowl(wicket);
    expect(last!.inningsEnded?.innings).toMatchObject({ wickets: 10, legalBalls: 10 });
  });
});

describe('match endpoints', () => {
  const app = createApp();

  it('GET /api/matches/:id/balls?since returns {"balls":[...]} after seq, ascending', async () => {
    await match();
    for (let i = 0; i < 5; i++) await bowl(single);
    const res = await request(app).get('/api/matches/m1/balls?since=2');
    expect(res.status).toBe(200);
    expect(res.body.balls.map((b: { seq: number }) => b.seq)).toEqual([3, 4, 5]);
    expect(res.body.balls[0]).toMatchObject({ matchId: 'm1', score: { runs: 3, overs: '0.3', wickets: 0 } });
  });

  it('since defaults to 0; invalid since is a 400; unknown match is a 404', async () => {
    await match();
    await bowl(dot);
    expect((await request(app).get('/api/matches/m1/balls')).body.balls).toHaveLength(1);
    expect((await request(app).get('/api/matches/m1/balls?since=-1')).status).toBe(400);
    expect((await request(app).get('/api/matches/m1/balls?since=abc')).status).toBe(400);
    expect((await request(app).get('/api/matches/zzz/balls')).status).toBe(404);
  });

  it('GET /api/matches lists matches with the live scoreboard', async () => {
    await match();
    await bowl({ ...dot, runsBat: 6 });
    const res = await request(app).get('/api/matches');
    expect(res.status).toBe(200);
    expect(res.body.matches[0]).toMatchObject({ id: 'm1', status: 'live', currentInnings: { runs: 6, overs: '0.1' } });
  });

  it('match detail has batting and bowling figures', async () => {
    await match();
    await bowl({ ...dot, runsBat: 4 });
    await bowl(wide);
    const detail = await getMatchDetail('m1');
    expect(detail.batters[0]).toMatchObject({ runs: 4, balls: 1, fours: 1 });
    expect(detail.bowlers[0]).toMatchObject({ runs: 5, legalBalls: 1, overs: '0.1' });
    expect(detail.striker).toBe(squadFor('Lions')[0]);
  });
});
