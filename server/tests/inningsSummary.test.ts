import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { WsServerMessage } from '@krikbuzz/shared';
import { createApp } from '../src/app';
import { prisma } from '../src/db/prisma';
import { numbersAreGrounded, numbersIn, setLlm } from '../src/ai/llm';
import { computeInningsFacts, draftSummary, generateInningsReport, highlightsFor } from '../src/ai/inningsSummary';
import { produceBall } from '../src/services/liveFeed.service';
import { startInningsSummaryWorker } from '../src/workers/inningsSummaryWorker';
import type { MatchHub } from '../src/realtime/hub';
import type { DeliveryOutcome } from '../src/cricket/scoring';
import { ballData, createMatch, resetDb } from './helpers/db';
import { downLlm, StubLlm } from './helpers/llm';

let restoreLlm: () => void = () => undefined;
afterEach(() => restoreLlm());
afterAll(() => prisma.$disconnect());

/**
 * A finished first innings built ball by ball, so every number is known:
 *   over 1 (Bowler One): A 4, A 6, B 1, wide, B bowled      = 12 runs, 1 wicket
 *   over 2 (Bowler Two): C 1, A 0                           = 1 run
 * Total 13/1. A: 10 off 3 balls (1 four, 1 six). Bowler One 1/12. Biggest over: 1 (12 runs).
 */
async function finishedFirstInnings(target: number | null = null, number = 1) {
  const innings = await prisma.innings.create({
    data: { matchId: 'test-match', number, gameNumber: 1, battingTeam: 'Team A', bowlingTeam: 'Team B', runs: 13, wickets: 1, legalBalls: 6, extras: 1, target, status: 'completed' },
  });
  const rows = [
    { batter: 'A', bowler: 'Bowler One', overNumber: 1, runsBat: 4 },
    { batter: 'A', bowler: 'Bowler One', overNumber: 1, runsBat: 6 },
    { batter: 'B', bowler: 'Bowler One', overNumber: 1, runsBat: 1 },
    { batter: 'B', bowler: 'Bowler One', overNumber: 1, extraType: 'wide' as const, extraRuns: 1, isLegal: false },
    { batter: 'B', bowler: 'Bowler One', overNumber: 1, isWicket: true, wicketKind: 'bowled', dismissedBatter: 'B' },
    { batter: 'C', bowler: 'Bowler Two', overNumber: 2, runsBat: 1 },
    { batter: 'A', bowler: 'Bowler Two', overNumber: 2, runsBat: 0 },
  ];
  const base = (await prisma.ball.count({ where: { matchId: 'test-match' } })) + 1;
  for (const [k, r] of rows.entries()) {
    await prisma.ball.create({ data: ballData('test-match', innings.id, base + k, { inningsNumber: number, ...r }) });
  }
  return innings;
}

beforeEach(async () => {
  await resetDb();
  await createMatch();
});

describe('innings facts and highlights (computed in code)', () => {
  it('finds the top scorer, best bowler and biggest over', async () => {
    const inn = await finishedFirstInnings();
    const f = await computeInningsFacts(inn.id);
    expect(f.topScorer).toEqual({ name: 'A', runs: 10, balls: 3, fours: 1, sixes: 1 });
    expect(f.bestBowler).toEqual({ name: 'Bowler One', wickets: 1, runs: 12, legalBalls: 4 });
    expect(f.biggestOver).toEqual({ over: 1, runs: 12, bowler: 'Bowler One' });
    expect(f.fours).toBe(1);
    expect(f.sixes).toBe(1);
  });

  it('writes exactly three highlight lines and a factual draft', async () => {
    const f = await computeInningsFacts((await finishedFirstInnings()).id);
    expect(highlightsFor(f)).toEqual([
      'Top scorer: A 10 off 3 balls (1 four, 1 six)',
      'Best bowling: Bowler One 1/12 in 0.4 overs',
      'Biggest over: over 1 went for 12 runs, bowled by Bowler One',
    ]);
    expect(draftSummary(f)).toBe('Team A finished on 13/1 in 1.0 overs, with 1 four and 1 six. Team B need 14 to win.');
  });

  it('includes the game result after a chase', async () => {
    await finishedFirstInnings(null, 1);
    const chase = await finishedFirstInnings(20, 2); // 13/1 chasing 20: Team B (bowling) win
    const f = await computeInningsFacts(chase.id);
    expect(f.result).toMatch(/won by 6 runs/);
    expect(draftSummary(f)).toContain(f.result!);
  });
});

describe('number check reads number words too', () => {
  const facts = 'Team A finished on 13/1 in 3.0 overs.\nTop scorer: A 9 off 11 balls (1 four, 0 sixes)';

  it('catches a wrong count written as a word (real model output seen in testing)', () => {
    expect(numbersAreGrounded('A made nine runs off eleven balls and two fours.', facts)).toBe(false); // 2 is not in the facts
    expect(numbersAreGrounded('A made nine runs off eleven balls with a four.', facts)).toBe(true);
  });

  it('treats 3.0 and "three" as the same value, and reads hyphenated or glued forms', () => {
    expect(numbersIn('in three overs')).toEqual([3]);
    expect(numbersAreGrounded('Team A batted three overs for 13/1.', facts)).toBe(true);
    expect(numbersIn('a nine\u2011run knock and a sixrun over')).toEqual([9, 6]);
  });

  it('does not read a boundary name as a count', () => {
    expect(numbersIn('hit a four, then another six, 1 four in all')).toEqual([1]);
    expect(numbersIn('four runs came off the over')).toEqual([4]);
  });
});

describe('AI wording with the grounding guard', () => {
  it('keeps AI text when every number in it comes from the facts', async () => {
    const stub = new StubLlm(() => 'Team A closed on 13/1, powered by A with 10 off 3 balls. Bowler One took 1/12.');
    restoreLlm = setLlm(stub);
    const r = await generateInningsReport((await finishedFirstInnings()).id, { useAi: true });
    expect(r.source).toBe('ai');
    expect(r.text).toContain('powered by A');
    expect(r.highlights).toHaveLength(3);
    expect(stub.calls[0]!.req.user).toContain('Top scorer: A 10 off 3 balls');
  });

  it('rejects AI text that invents a number and uses the template', async () => {
    restoreLlm = setLlm(new StubLlm(() => 'Team A smashed 99 runs in a thriller.'));
    const r = await generateInningsReport((await finishedFirstInnings()).id, { useAi: true });
    expect(r.source).toBe('fallback');
    expect(r.text).toBe('Team A finished on 13/1 in 1.0 overs, with 1 four and 1 six. Team B need 14 to win.');
  });

  it('rejects "bowled out" when fewer than 10 wickets fell (real model output seen in testing)', async () => {
    restoreLlm = setLlm(new StubLlm(() => 'Team A were bowled out for 13/1 in 1.0 overs.'));
    const r = await generateInningsReport((await finishedFirstInnings()).id, { useAi: true });
    expect(r.source).toBe('fallback');
  });

  it('falls back when the AI is down, and never calls it when useAi is false', async () => {
    restoreLlm = setLlm(downLlm());
    expect((await generateInningsReport((await finishedFirstInnings()).id, { useAi: true })).source).toBe('fallback');

    const stub = new StubLlm(() => 'unused');
    restoreLlm = setLlm(stub);
    await generateInningsReport((await finishedFirstInnings(null, 3)).id, { useAi: false });
    expect(stub.calls).toHaveLength(0);
  });

  it('stores one summary per innings, even when two requests race', async () => {
    restoreLlm = setLlm(downLlm());
    const inn = await finishedFirstInnings();
    const [a, b] = await Promise.all([generateInningsReport(inn.id, { useAi: false }), generateInningsReport(inn.id, { useAi: false })]);
    expect(a.text).toBe(b.text);
    expect(await prisma.inningsReport.count({ where: { inningsId: inn.id } })).toBe(1);
  });
});

describe('worker and API', () => {
  const dot: DeliveryOutcome = { runsBat: 0, extraType: null, extraRuns: 0, isWicket: false };
  const four: DeliveryOutcome = { ...dot, runsBat: 4 };

  function fakeHub(viewers: number) {
    const sent: Array<{ matchId: string; msg: WsServerMessage }> = [];
    const hub = { clientCount: () => viewers, publish: (matchId: string, msg: WsServerMessage) => sent.push({ matchId, msg }) };
    return { hub: hub as unknown as MatchHub, sent };
  }
  const waitFor = async (cond: () => boolean) => {
    for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 50));
  };

  it('publishes an innings_summary after the last ball of an innings, AI only when someone watches', async () => {
    await prisma.match.update({ where: { id: 'test-match' }, data: { oversPerInnings: 1 } });
    const stub = new StubLlm(() => 'Team A ended their innings well.');
    restoreLlm = setLlm(stub);
    const { hub, sent } = fakeHub(0); // nobody watching
    const stop = startInningsSummaryWorker(hub);
    try {
      for (const o of [four, dot, dot, dot, dot, four]) await produceBall('test-match', { outcome: o });
      await waitFor(() => sent.length > 0);
    } finally {
      stop();
    }
    expect(sent).toHaveLength(1);
    const msg = sent[0]!.msg;
    expect(msg.type).toBe('innings_summary');
    if (msg.type !== 'innings_summary') return;
    expect(msg.summary.runs).toBe(8);
    expect(msg.summary.overs).toBe('1.0');
    expect(msg.summary.highlights).toHaveLength(3);
    expect(msg.summary.source).toBe('fallback'); // no viewers → no AI call
    expect(stub.calls).toHaveLength(0);
  });

  it('spends AI on at most one summary per interval', async () => {
    await prisma.match.update({ where: { id: 'test-match' }, data: { oversPerInnings: 1 } });
    restoreLlm = setLlm(new StubLlm(() => 'A tidy innings from both sides.'));
    const { hub, sent } = fakeHub(3);
    const stop = startInningsSummaryWorker(hub, { minAiIntervalMs: 60_000 });
    try {
      for (let i = 0; i < 12; i++) await produceBall('test-match', { outcome: dot }); // two innings of 6 balls
      await waitFor(() => sent.length >= 2);
    } finally {
      stop();
    }
    const sources = sent.map((s) => (s.msg.type === 'innings_summary' ? s.msg.summary.source : null));
    expect(sources).toEqual(['ai', 'fallback']);
  });

  it('GET /api/matches/:id returns the latest summary as lastReport', async () => {
    restoreLlm = setLlm(downLlm());
    const inn = await finishedFirstInnings();
    await generateInningsReport(inn.id, { useAi: false });
    const res = await request(createApp()).get('/api/matches/test-match');
    expect(res.status).toBe(200);
    expect(res.body.match.lastReport).toMatchObject({ inningsNumber: 1, runs: 13, wickets: 1, overs: '1.0', source: 'fallback' });
    expect(res.body.match.lastReport.highlights).toHaveLength(3);
  });
});
