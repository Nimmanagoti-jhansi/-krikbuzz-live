/**
 * Sliding-window rate limiter: at most `limit` events per `windowMs` per key.
 * Keeps the timestamps of recent events per key; old ones fall out of the window.
 *
 * In memory, so it is per server process. With several instances this would
 * move to Redis (INCR + EXPIRE, or a sorted set) so all instances share counts.
 */
export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {
    // Periodically forget idle keys so memory doesn't grow forever.
    setInterval(() => this.prune(), Math.max(windowMs, 60_000)).unref();
  }

  /** Records an attempt. Returns whether it is allowed and, if not, when to retry. */
  hit(key: string, now = Date.now()): { allowed: boolean; retryAfterMs: number } {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return { allowed: false, retryAfterMs: this.windowMs - (now - recent[0]!) };
    }
    recent.push(now);
    this.hits.set(key, recent);
    return { allowed: true, retryAfterMs: 0 };
  }

  reset(): void {
    this.hits.clear();
  }

  private prune(now = Date.now()) {
    for (const [key, times] of this.hits) {
      if (times.every((t) => now - t >= this.windowMs)) this.hits.delete(key);
    }
  }
}
