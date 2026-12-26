import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { prisma } from '../src/db/prisma';
import { numbersAreGrounded, setLlm } from '../src/ai/llm';
import { ballFacts, fallbackCommentary, generateCommentary } from '../src/ai/commentary';
import { askMatch, classify } from '../src/ai/ask';
import { recordNextDelivery } from '../src/services/ball.service';
import { toBallDto } from '../src/services/ballDto';
import { produceBall } from '../src/services/liveFeed.service';
import { CommentaryWorker } from '../src/workers/commentaryWorker';
import { askLimiter } from '../src/routes/matches.routes';
import type { DeliveryOutcome } from '../src/cricket/scoring';
import type { BallDto } from '@krikbuzz/shared';
import { resetDb } from './helpers/db';
import { downLlm, StubLlm } from './helpers/llm';

const app = createApp();
const dot: DeliveryOutcome = { runsBat: 0, extraType: null, extraRuns: 0, isWicket: false };
const runs = (n: number): DeliveryOutcome => ({ ...dot, runsBat: n });
const wicket: DeliveryOutcome = { ...dot, isWicket: true, wicketKind: 'caught' };
const bowl = (o: DeliveryOutcome) => recordNextDelivery('a', { outcome: o });

let restoreLlm: () => void = () => undefined;

beforeEach(async () => {
  await resetDb();
  askLimiter.limiter.reset();
  await prisma.match.create({ data: { id: 'a', title: 'A', teamA: 'Deccan Falcons', teamB: 'Coastal Cyclones', venue: 'V', oversPerInnings: 5 } });
});
afterEach(() => restoreLlm());
afterAll(() => prisma.$disconnect());

async function sampleBall(o: DeliveryOutcome = runs(4)): Promise<BallDto> {
  const d = await bowl(o);
  return toBallDto(d.ball, d.innings);
}

describe('commentary', () => {
  it('sends the model only the ball facts', async () => {
    const ball = await sampleBall(runs(4));
    const stub = new StubLlm(() => `FOUR! ${ball.batter} finds the boundary.`);
    restoreLlm = setLlm(stub);
    const line = await generateCommentary(ball, true);
    expect(line).toEqual({ text: `FOUR! ${ball.batter} finds the boundary.`, source: 'ai' });
    expect(stub.calls[0]!.req.user).toBe(`Facts:\n${ballFacts(ball)}`);
    expect(ballFacts(ball)).toContain('FOUR runs');
  });

  it('rejects AI text that invents a number, and falls back', async () => {
    const ball = await sampleBall(runs(4));
    restoreLlm = setLlm(new StubLlm(() => `${ball.batter} hits his 37th boundary of the season!`));
    const line = await generateCommentary(ball, true);
    expect(line.source).toBe('fallback');
    expect(line.text).toBe(fallbackCommentary(ball));
  });

  it('falls back when the AI provider is down', async () => {
    const ball = await sampleBall(wicket);
    restoreLlm = setLlm(downLlm());
    const line = await generateCommentary(ball, true);
    expect(line.source).toBe('fallback');
    expect(line.text).toMatch(/OUT!|Wicket!/);
    expect(line.text).toContain(ball.dismissedBatter!);
  });

  it('fallback lines are deterministic and only use the ball data', async () => {
    const ball = await sampleBall(runs(6));
    expect(fallbackCommentary(ball)).toBe(fallbackCommentary(ball));
    expect(numbersAreGrounded(fallbackCommentary(ball), JSON.stringify(ball))).toBe(true);
  });

  it('the worker stores exactly one line per ball, after the ball, without blocking it', async () => {
    // An AI that never answers: balls must still be recorded and returned at once.
    let release: (v: string) => void = () => undefined;
    const slow = new Promise<string>((r) => (release = r));
    const stub = new StubLlm(() => 'unused');
    stub.complete = async () => slow;
    restoreLlm = setLlm(stub);
    const sent: Array<{ seq: number; source: string }> = [];
    const worker = new CommentaryWorker({
      viewerCount: () => 1,
      onCommentary: (_m, line) => sent.push(line),
      burst: 10,
      perHour: 0,
    });
    worker.start();
    try {
      const d1 = await produceBall('a', { outcome: dot });
      const d2 = await produceBall('a', { outcome: runs(1) });
      // Both balls are committed while the AI is still "thinking" about ball 1.
      expect(await prisma.ball.count()).toBe(2);
      expect(await prisma.commentary.count()).toBe(0);
      release('Good ball.');
      await worker.idle();
      const rows = await prisma.commentary.findMany({ orderBy: { seq: 'asc' } });
      expect(rows.map((r) => r.seq)).toEqual([d1.ball.seq, d2.ball.seq]);
      expect(sent.map((s) => s.seq)).toEqual([1, 2]);

      // Replaying the same ball cannot create a second commentary row.
      worker.enqueue({ ball: toBallDto(d1.ball, d1.innings), ballId: d1.ball.id });
      await worker.idle();
      expect(await prisma.commentary.count()).toBe(2);
    } finally {
      worker.stop();
    }
  });

  it('saves AI quota: no viewers → fallback; budget exhausted → fallback', async () => {
    const stub = new StubLlm(() => 'Nice.');
    restoreLlm = setLlm(stub);
    const noViewers = new CommentaryWorker({ viewerCount: () => 0, onCommentary: () => undefined, burst: 10, perHour: 0 });
    noViewers.start();
    await produceBall('a', { outcome: dot });
    await noViewers.idle();
    noViewers.stop();
    expect(stub.calls).toHaveLength(0);
    expect(noViewers.stats.fallback).toBe(1);

    const tiny = new CommentaryWorker({ viewerCount: () => 3, onCommentary: () => undefined, burst: 1, perHour: 0 });
    tiny.start();
    await produceBall('a', { outcome: runs(4) }); // uses the only token
    await produceBall('a', { outcome: runs(6) }); // none left
    await tiny.idle();
    tiny.stop();
    expect(tiny.stats).toMatchObject({ ai: 1, fallback: 1 });
  });

  it('replayed/REST balls carry their stored commentary', async () => {
    restoreLlm = setLlm(new StubLlm(() => 'Dot ball.'));
    const worker = new CommentaryWorker({ viewerCount: () => 1, onCommentary: () => undefined, burst: 5, perHour: 0 });
    worker.start();
    await produceBall('a', { outcome: { ...dot, runsBat: 4 } });
    await worker.idle();
    worker.stop();
    const res = await request(app).get('/api/matches/a/balls?since=0');
    expect(res.body.balls[0]).toMatchObject({ commentary: expect.any(String), commentarySource: expect.stringMatching(/ai|fallback/) });
  });
});

describe('ask the match: classification', () => {
  const players = ['Arjun Rao', 'Varun Gowda'];
  it.each([
    ['Who is the top scorer?', 'top_scorer'],
    ['What is the current score?', 'current_score'],
    ['How many wickets have fallen?', 'wickets'],
    ['What is the current run rate?', 'run_rate'],
    ['How many runs were scored in the last over?', 'last_over'],
    ['Who has taken the most wickets?', 'top_wicket_taker'],
    ['How many runs does Arjun have?', 'player'],
    ['How many sixes so far?', 'boundaries'],
    ['How many do they need to win?', 'target'],
    ['Who will win the match?', 'speculative'],
    ['What is the weather like?', 'speculative'],
    ['Tell me a joke', 'unknown'],
  ])('%s → %s', (q, intent) => {
    expect(classify(q, players).intent).toBe(intent);
  });
});

describe('ask the match: grounded answers', () => {
  async function playSome() {
    // Arjun Rao (opener) hits 4, 6 → 10 runs; then a wicket.
    await bowl(runs(4));
    await bowl(runs(6));
    await bowl(runs(1));
    await bowl(wicket);
  }

  it('answers from the database (template path, AI down)', async () => {
    restoreLlm = setLlm(downLlm());
    await playSome();
    const top = await askMatch('a', 'Who is the top scorer?');
    expect(top).toMatchObject({ intent: 'top_scorer', source: 'template' });
    expect(top.answer).toBe('The top scorer in game 1 is Arjun Rao with 11 runs off 3 balls (1 fours, 1 sixes).');

    const score = await askMatch('a', 'What is the current score?');
    expect(score.answer).toBe('Deccan Falcons (game 1, innings 1) are 11/1 in 0.4 overs.');

    const wkts = await askMatch('a', 'How many wickets have fallen?');
    expect(wkts.answer).toContain('1 wicket has fallen');

    const rr = await askMatch('a', 'What is the current run rate?');
    expect(rr.answer).toContain('16.50'); // 11 runs off 4 balls = 16.50 per over
  });

  it('uses the AI wording only when every number in it is grounded', async () => {
    await playSome();
    restoreLlm = setLlm(new StubLlm(() => 'Arjun Rao leads the way with 11 runs from 3 balls.'));
    expect(await askMatch('a', 'Who is the top scorer?')).toMatchObject({ source: 'ai', answer: 'Arjun Rao leads the way with 11 runs from 3 balls.' });

    restoreLlm();
    restoreLlm = setLlm(new StubLlm(() => 'Arjun Rao has 54 runs, his best this season!'));
    const guarded = await askMatch('a', 'Who is the top scorer?');
    expect(guarded.source).toBe('template');
    expect(guarded.answer).toContain('11 runs');
  });

  it('refuses questions the data cannot answer', async () => {
    restoreLlm = setLlm(downLlm());
    await playSome();
    expect(await askMatch('a', 'Who will win?')).toMatchObject({ source: 'refusal', intent: 'speculative' });
    expect(await askMatch('a', 'What is the capital of France?')).toMatchObject({ source: 'refusal', intent: 'unknown' });
  });

  it('refuses when the data does not exist yet', async () => {
    restoreLlm = setLlm(downLlm());
    const res = await askMatch('a', 'Who is the top scorer?');
    expect(res.source).toBe('refusal');
    expect(res.answer).toMatch(/don't have the data/);
  });

  it('POST /api/matches/:id/ask returns {"answer": "..."} (contract)', async () => {
    restoreLlm = setLlm(downLlm());
    await playSome();
    const res = await request(app).post('/api/matches/a/ask').send({ question: 'How many wickets have fallen?' });
    expect(res.status).toBe(200);
    expect(typeof res.body.answer).toBe('string');
    expect((await request(app).post('/api/matches/zzz/ask').send({ question: 'score?' })).status).toBe(404);
    expect((await request(app).post('/api/matches/a/ask').send({ question: '' })).status).toBe(400);
  });
});
