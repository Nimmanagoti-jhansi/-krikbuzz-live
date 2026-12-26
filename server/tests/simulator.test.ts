import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/db/prisma';
import { releaseLease, tryAcquireLease } from '../src/simulator/lease';
import { Simulator, startSimulator, stopAllSimulators } from '../src/simulator/simulator';
import { createMatch, resetDb } from './helpers/db';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(resetDb);
afterEach(() => stopAllSimulators());
afterAll(() => prisma.$disconnect());

describe('leader lease', () => {
  it('only one owner holds it; the owner can renew it', async () => {
    expect(await tryAcquireLease('sim:x', 'A', 5000)).toBe(true);
    expect(await tryAcquireLease('sim:x', 'B', 5000)).toBe(false);
    expect(await tryAcquireLease('sim:x', 'A', 5000)).toBe(true);
  });

  it('an expired lease can be taken over (leader crashed)', async () => {
    expect(await tryAcquireLease('sim:y', 'A', 300)).toBe(true);
    await sleep(600);
    expect(await tryAcquireLease('sim:y', 'B', 5000)).toBe(true);
    expect(await tryAcquireLease('sim:y', 'A', 5000)).toBe(false);
  });

  it('a released lease is free immediately', async () => {
    await tryAcquireLease('sim:z', 'A', 60_000);
    await releaseLease('sim:z', 'A');
    expect(await tryAcquireLease('sim:z', 'B', 5000)).toBe(true);
  });

  it('exactly one of many simultaneous contenders wins', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => tryAcquireLease('sim:race', `owner-${i}`, 5000)));
    expect(results.filter(Boolean)).toHaveLength(1);
  });
});

describe('simulator loop', () => {
  it('bowls continuously with contiguous seq numbers', async () => {
    await createMatch('loop');
    startSimulator('loop', 200);
    await sleep(3000);
    await stopAllSimulators();
    const seqs = (await prisma.ball.findMany({ where: { matchId: 'loop' }, orderBy: { seq: 'asc' } })).map((b) => b.seq);
    expect(seqs.length).toBeGreaterThanOrEqual(3);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
  });

  it('starting twice in one process does not create a second loop', async () => {
    await createMatch('once');
    const a = startSimulator('once', 1000);
    const b = startSimulator('once', 1000);
    expect(a).toBe(b);
  });

  it('two processes (two simulators) never both bowl: no duplicate balls', async () => {
    await createMatch('pair');
    const one = new Simulator('pair', 200);
    const two = new Simulator('pair', 200);
    one.start();
    two.start();
    await sleep(3000);
    await Promise.all([one.stop(), two.stop()]);

    const balls = await prisma.ball.findMany({ where: { matchId: 'pair' }, orderBy: { seq: 'asc' } });
    const seqs = balls.map((b) => b.seq);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
    // With one leader at 200ms we expect at most ~15 balls in 3s; two leaders would give ~2x.
    expect(balls.length).toBeLessThanOrEqual(17);
  });
});
