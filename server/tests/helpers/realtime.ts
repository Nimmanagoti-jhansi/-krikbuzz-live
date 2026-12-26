import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import type { WsServerMessage } from '@krikbuzz/shared';
import { createAppServer, type AppServer, type AppServerOptions } from '../../src/server';

/** Starts a full server (HTTP + WebSocket hub) on a random free port. */
export async function startTestServer(opts: AppServerOptions = {}): Promise<AppServer & { wsUrl: string; httpUrl: string }> {
  const server = createAppServer(opts);
  await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
  const { port } = server.httpServer.address() as AddressInfo;
  return { ...server, wsUrl: `ws://127.0.0.1:${port}`, httpUrl: `http://127.0.0.1:${port}` };
}

/** A test WebSocket client that records every message with its arrival time. */
export class TestClient {
  readonly messages: Array<WsServerMessage & { receivedAt: number }> = [];
  readonly ws: WebSocket;
  closeCode: number | null = null;
  private waiters: Array<() => void> = [];

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (data) => {
      this.messages.push({ ...(JSON.parse(data.toString()) as WsServerMessage), receivedAt: performance.now() });
      this.notify();
    });
    this.ws.on('close', (code) => {
      this.closeCode = code;
      this.notify();
    });
  }

  static connect(baseUrl: string, matchId: string, since = 0) {
    return new TestClient(`${baseUrl}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`);
  }

  balls() {
    return this.messages.filter((m) => m.type === 'ball') as Array<Extract<WsServerMessage, { type: 'ball' }> & { receivedAt: number }>;
  }

  seqs(): number[] {
    return this.balls().map((b) => b.seq);
  }

  lastSeq(): number {
    return this.seqs().at(-1) ?? 0;
  }

  /** Resolves when `predicate` is true, or rejects after `timeoutMs`. */
  async waitFor(predicate: () => boolean, timeoutMs = 15_000, what = 'condition'): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(`Timed out waiting for ${what}. Seqs: ${this.seqs().join(',')}`);
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, Math.min(remaining, 250));
        this.waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  }

  waitForReplayComplete(timeoutMs?: number) {
    return this.waitFor(() => this.messages.some((m) => m.type === 'replay_complete'), timeoutMs, 'replay_complete');
  }

  waitForSeq(seq: number, timeoutMs?: number) {
    return this.waitFor(() => this.lastSeq() >= seq, timeoutMs, `seq ${seq}`);
  }

  close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return Promise.resolve();
    return new Promise((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }

  private notify() {
    const w = this.waiters;
    this.waiters = [];
    w.forEach((fn) => fn());
  }
}

/** Throws unless seqs are exactly from..to with no gaps, duplicates or reordering. */
export function expectContiguous(seqs: number[], from: number, to: number) {
  const expected = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  if (seqs.length !== expected.length || seqs.some((s, i) => s !== expected[i])) {
    throw new Error(`Expected seqs ${from}..${to}, got [${seqs.join(',')}]`);
  }
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)]!;
}
