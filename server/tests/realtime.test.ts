import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/db/prisma';
import { produceBall } from '../src/services/liveFeed.service';
import { onDelivery } from '../src/events/bus';
import { createMatch, resetDb } from './helpers/db';
import { expectContiguous, percentile, startTestServer, TestClient } from './helpers/realtime';

/**
 * Realtime integration tests against a real server, real WebSockets and the
 * real (test) database. Balls are produced through the same produceBall()
 * path the simulator uses.
 */
type Server = Awaited<ReturnType<typeof startTestServer>>;
let server: Server;
let clients: TestClient[] = [];

function connect(matchId: string, since = 0) {
  const c = TestClient.connect(server.wsUrl, matchId, since);
  clients.push(c);
  return c;
}

beforeAll(async () => {
  // Commentary/scoring off: these tests assert the exact sequence of ball messages.
  server = await startTestServer({ commentary: false, scoring: false, summaries: false });
});
afterAll(async () => {
  await server.close();
  await prisma.$disconnect();
});
beforeEach(async () => {
  await resetDb();
  await createMatch('rt');
});
afterEach(async () => {
  await Promise.all(clients.map((c) => c.close()));
  clients = [];
});

describe('fan-out to many clients', () => {
  it('delivers every ball to 50 concurrent clients, in order, well under 1 second', async () => {
    const CLIENTS = 50;
    const BALLS = 20;

    // Record the moment each ball is announced (right after COMMIT).
    const publishedAt = new Map<number, number>();
    const unsubscribe = onDelivery('latency-probe', ({ ball }) => {
      publishedAt.set(ball.seq, performance.now());
    });

    const fans = Array.from({ length: CLIENTS }, () => connect('rt'));
    await Promise.all(fans.map((c) => c.waitForReplayComplete()));
    expect(server.hub.clientCount('rt')).toBe(CLIENTS);

    for (let i = 0; i < BALLS; i++) await produceBall('rt');
    await Promise.all(fans.map((c) => c.waitForSeq(BALLS)));
    unsubscribe();

    const latencies: number[] = [];
    for (const fan of fans) {
      expectContiguous(fan.seqs(), 1, BALLS); // every ball, in order, exactly once
      for (const b of fan.balls()) latencies.push(b.receivedAt - publishedAt.get(b.seq)!);
    }
    latencies.sort((a, b) => a - b);
    const stats = {
      deliveries: latencies.length,
      p50: percentile(latencies, 50).toFixed(2),
      p95: percentile(latencies, 95).toFixed(2),
      p99: percentile(latencies, 99).toFixed(2),
      max: latencies.at(-1)!.toFixed(2),
    };
    console.log(`[latency] ${CLIENTS} clients x ${BALLS} balls, commit → client (ms):`, stats);

    expect(latencies).toHaveLength(CLIENTS * BALLS);
    expect(latencies.at(-1)!).toBeLessThan(1000);
  });

  it('only sends a match\'s balls to that match\'s clients', async () => {
    await createMatch('other');
    const rtFan = connect('rt');
    const otherFan = connect('other');
    await Promise.all([rtFan.waitForReplayComplete(), otherFan.waitForReplayComplete()]);

    await produceBall('rt');
    await produceBall('rt');
    await rtFan.waitForSeq(2);
    expect(otherFan.balls()).toHaveLength(0);
  });

  it('every ball message has "type":"ball" and an integer "seq" (contract)', async () => {
    const fan = connect('rt');
    await fan.waitForReplayComplete();
    await produceBall('rt');
    await fan.waitForSeq(1);
    const ball = fan.balls()[0]!;
    expect(ball.type).toBe('ball');
    expect(Number.isInteger(ball.seq)).toBe(true);
    expect(ball).toMatchObject({ matchId: 'rt', score: { overs: expect.stringMatching(/^\d+\.\d$/) } });
  });
});

describe('reconnect and replay', () => {
  it('a reconnecting client gets every missed ball, in order, before live ones', async () => {
    const fan = connect('rt');
    await fan.waitForReplayComplete();
    for (let i = 0; i < 5; i++) await produceBall('rt');
    await fan.waitForSeq(5);
    await fan.close(); // phone loses signal

    for (let i = 0; i < 5; i++) await produceBall('rt'); // balls 6-10 while offline

    const back = connect('rt', fan.lastSeq()); // since=5
    await back.waitForReplayComplete();
    expectContiguous(back.seqs(), 6, 10);

    await produceBall('rt'); // live again
    await back.waitForSeq(11);
    expectContiguous(back.seqs(), 6, 11);

    // Replayed balls came before replay_complete; the live one after it.
    const types = back.messages.map((m) => (m.type === 'ball' ? m.seq : m.type));
    expect(types).toEqual(['hello', 6, 7, 8, 9, 10, 'replay_complete', 11]);
  });

  it('new clients joining with since=0 get the whole history', async () => {
    for (let i = 0; i < 4; i++) await produceBall('rt');
    const fan = connect('rt', 0);
    await fan.waitForReplayComplete();
    expectContiguous(fan.seqs(), 1, 4);
  });

  it('a client that is already up to date gets no replay', async () => {
    for (let i = 0; i < 3; i++) await produceBall('rt');
    const fan = connect('rt', 3);
    await fan.waitForReplayComplete();
    expect(fan.balls()).toHaveLength(0);
  });

  it('NO gaps and NO duplicates when clients connect WHILE balls are being produced', async () => {
    const TOTAL = 30;
    // Keep producing balls back-to-back in the background...
    const producing = (async () => {
      for (let i = 0; i < TOTAL; i++) await produceBall('rt');
    })();

    // ...while 25 clients connect at different moments with different `since`.
    const joiners: TestClient[] = [];
    for (let i = 0; i < 25; i++) {
      await new Promise((r) => setTimeout(r, 60));
      const current = (await prisma.match.findUniqueOrThrow({ where: { id: 'rt' } })).lastSeq;
      const since = i % 2 === 0 ? 0 : Math.max(0, current - 3); // half from scratch, half "reconnecting"
      const c = connect('rt', since);
      (c as TestClient & { since?: number }).since = since;
      joiners.push(c);
    }
    await producing;
    await Promise.all(joiners.map((c) => c.waitForSeq(TOTAL)));

    for (const c of joiners) {
      const since = (c as TestClient & { since?: number }).since!;
      expectContiguous(c.seqs(), since + 1, TOTAL);
    }
  }, 45_000); // 30 balls + 25 replays against a cloud database: give it headroom

  it('multiple disconnect/reconnect cycles never lose or repeat a ball', async () => {
    let since = 0;
    const received: number[] = [];
    for (let cycle = 0; cycle < 3; cycle++) {
      const c = connect('rt', since);
      await c.waitForReplayComplete();
      await produceBall('rt');
      await produceBall('rt');
      await c.waitForSeq((cycle + 1) * 2);
      received.push(...c.seqs());
      since = c.lastSeq();
      await c.close();
    }
    expectContiguous(received, 1, 6);
  });
});

describe('bad requests', () => {
  it('rejects an unknown match with an error message and close code 1008', async () => {
    const c = connect('does-not-exist');
    await c.waitFor(() => c.closeCode !== null, 5000, 'close');
    expect(c.messages[0]).toMatchObject({ type: 'error', code: 'MATCH_NOT_FOUND' });
    expect(c.closeCode).toBe(1008);
  });

  it('rejects an invalid since', async () => {
    const c = new TestClient(`${server.wsUrl}/ws?matchId=rt&since=-4`);
    clients.push(c);
    await c.waitFor(() => c.closeCode !== null, 5000, 'close');
    expect(c.messages[0]).toMatchObject({ type: 'error', code: 'BAD_REQUEST' });
  });
});
