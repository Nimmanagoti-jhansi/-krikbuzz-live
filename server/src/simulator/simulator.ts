import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { produceBall } from '../services/liveFeed.service';
import { releaseLease, tryAcquireLease } from './lease';

/**
 * Drives a match forever: one ball every `intervalMs`, server-side, whether
 * or not anyone has the app open.
 *
 * Guarantees:
 * - One loop per process: start() is idempotent and ticks never overlap
 *   (the next tick is scheduled only after the current one finishes).
 * - One bowler across processes: each tick first renews the DB lease; a
 *   process without the lease skips the tick (it stays on standby and takes
 *   over within LEASE_TTL if the leader dies).
 * - Even if two processes ever did bowl at once, the match-row lock in
 *   recordNextDelivery still keeps seq unique and ordered.
 */
const LEASE_TTL_MS = 10_000;

export class Simulator {
  readonly ownerId = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private isLeader = false;
  /** The tick currently executing, so stop() can wait for it to finish. */
  private inFlight: Promise<void> | null = null;

  constructor(
    private readonly matchId: string,
    private readonly intervalMs: number,
  ) {}

  private get leaseName() {
    return `simulator:${this.matchId}`;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    console.log(`[simulator] starting for "${this.matchId}" every ${this.intervalMs}ms as ${this.ownerId}`);
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    // Let a ball that is mid-transaction finish cleanly before releasing the
    // lease (otherwise shutdown could race the open transaction).
    if (this.inFlight) await this.inFlight;
    if (this.isLeader) {
      await releaseLease(this.leaseName, this.ownerId).catch((err: unknown) =>
        console.error('[simulator] failed to release lease:', err),
      );
      this.isLeader = false;
    }
  }

  private schedule(delayMs: number) {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      this.inFlight = this.tick().finally(() => {
        this.inFlight = null;
      });
    }, delayMs);
  }

  private async tick() {
    const startedAt = Date.now();
    try {
      const leader = await tryAcquireLease(this.leaseName, this.ownerId, LEASE_TTL_MS);
      if (leader !== this.isLeader) {
        console.log(`[simulator] ${leader ? 'acquired' : 'lost'} lease for "${this.matchId}"`);
        this.isLeader = leader;
      }
      if (leader) await produceBall(this.matchId);
    } catch (err) {
      // Log and keep going: a transient DB error must not end the match.
      console.error('[simulator] tick failed:', err);
    } finally {
      // Keep a steady rhythm: subtract the time this tick took.
      this.schedule(Math.max(0, this.intervalMs - (Date.now() - startedAt)));
    }
  }
}

// One simulator per match per process.
const simulators = new Map<string, Simulator>();

export function startSimulator(matchId: string, intervalMs: number): Simulator {
  let sim = simulators.get(matchId);
  if (!sim) {
    sim = new Simulator(matchId, intervalMs);
    simulators.set(matchId, sim);
  }
  sim.start();
  return sim;
}

export async function stopAllSimulators(): Promise<void> {
  await Promise.all([...simulators.values()].map((s) => s.stop()));
  simulators.clear();
}
