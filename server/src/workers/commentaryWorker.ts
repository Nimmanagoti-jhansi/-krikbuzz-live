import type { BallDto } from '@krikbuzz/shared';
import { prisma } from '../db/prisma';
import { onDelivery } from '../events/bus';
import { toBallDto } from '../services/ballDto';
import { generateCommentary } from '../ai/commentary';
import { getLlm } from '../ai/llm';
import { env } from '../config/env';

/**
 * Background commentary worker.
 *
 * The ball is already committed and broadcast before this runs: commentary can
 * never delay or block the live feed. Each ball is queued; a single worker loop
 * turns it into a line (AI or fallback), stores it (unique per ball, so a retry
 * can't create two), then announces it so the hub can send it.
 *
 * AI budget: a token bucket (burst + hourly refill) because the free AI tier
 * allows ~100 requests per model per day. AI is only spent while someone is
 * watching, and wickets/boundaries get priority when the bucket runs low.
 */

interface Job {
  ball: BallDto;
  ballId: number;
}

export interface CommentaryWorkerOptions {
  /** How many fans are watching this match right now (from the hub). */
  viewerCount: (matchId: string) => number;
  /** Called with each stored line, e.g. to broadcast it. */
  onCommentary: (matchId: string, line: { seq: number; text: string; source: 'ai' | 'fallback' }) => void;
  burst?: number;
  perHour?: number;
}

const MAX_QUEUE = 50; // beyond this we are falling behind: skip AI for old balls

export class CommentaryWorker {
  private readonly queue: Job[] = [];
  private processing = false;
  private tokens: number;
  private lastRefill = Date.now();
  private readonly burst: number;
  private readonly perHour: number;
  private unsubscribe: (() => void) | null = null;
  readonly stats = { ai: 0, fallback: 0, failed: 0 };

  constructor(private readonly opts: CommentaryWorkerOptions) {
    this.burst = opts.burst ?? env.AI_COMMENTARY_BURST;
    this.perHour = opts.perHour ?? env.AI_COMMENTARY_PER_HOUR;
    this.tokens = this.burst;
  }

  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = onDelivery('commentary-worker', ({ ball, innings }) => {
      this.enqueue({ ball: toBallDto(ball, innings), ballId: ball.id });
    });
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  enqueue(job: Job): void {
    this.queue.push(job);
    void this.drain();
  }

  /** Resolves when the queue is empty (used by tests). */
  async idle(): Promise<void> {
    while (this.processing || this.queue.length) await new Promise((r) => setTimeout(r, 20));
  }

  private async drain(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    try {
      while (this.queue.length) {
        const job = this.queue.shift()!;
        try {
          await this.process(job, this.queue.length < MAX_QUEUE);
        } catch (err) {
          this.stats.failed += 1;
          console.error(`[commentary] failed for seq ${job.ball.seq}:`, err);
        }
      }
    } finally {
      this.processing = false;
    }
  }

  private async process(job: Job, mayUseAi: boolean): Promise<void> {
    const useAi = mayUseAi && this.shouldUseAi(job.ball);
    const line = await generateCommentary(job.ball, useAi);
    this.stats[line.source] += 1;

    // skipDuplicates + unique(ballId): storing twice is impossible.
    await prisma.commentary.createMany({
      data: [{ ballId: job.ballId, matchId: job.ball.matchId, seq: job.ball.seq, text: line.text, source: line.source }],
      skipDuplicates: true,
    });
    this.opts.onCommentary(job.ball.matchId, { seq: job.ball.seq, ...line });
  }

  /** Token bucket: spend one token per AI line, refill `perHour` tokens per hour. */
  private shouldUseAi(ball: BallDto): boolean {
    if (!getLlm().available('commentary')) return false;
    if (this.opts.viewerCount(ball.matchId) === 0) return false; // nobody watching: save quota

    const now = Date.now();
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.lastRefill) / 3_600_000) * this.perHour);
    this.lastRefill = now;

    const important = ball.isWicket || ball.runsBat >= 4;
    const threshold = important ? 1 : Math.min(5, this.burst); // keep a reserve for big moments
    if (this.tokens < threshold) return false;
    this.tokens -= 1;
    return true;
  }
}
