import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { WsServerMessage } from '@krikbuzz/shared';
import { prisma } from '../db/prisma';
import { getBallsAfter } from '../services/match.service';

/**
 * WebSocket hub at /ws?matchId=<id>&since=<seq>.
 *
 * RECONNECT WITHOUT GAPS OR DUPLICATES
 * A reconnecting client says "I have everything up to seq = since". The hard
 * part is the moment between reading history from the DB and switching to
 * live: a ball committed in that window could be missed or sent twice.
 *
 *   1. Client connects with `since`.
 *   2. Register the client in REPLAYING mode. From this instant every live
 *      message for the match is BUFFERED for it, not sent.
 *   3. Read the high-water mark = Match.lastSeq. Balls are published only
 *      after COMMIT, and lastSeq is updated in the same transaction as the
 *      ball, so every ball <= highWater is committed and readable.
 *   4. Page through balls with since < seq <= highWater from the DB...
 *   5. ...and send them in ascending order.
 *   6. Flush the buffer in order, skipping any ball whose seq was already
 *      sent (a ball can be both in the DB page and in the buffer).
 *   7. Switch to LIVE: from now on messages are sent directly.
 *
 * Why nothing is lost: any ball committed after step 3 is published after
 * step 2 (registration came first), so it lands in the buffer. Any ball
 * committed before step 3 has seq <= highWater, so it is in the DB read.
 * Why nothing is duplicated: each client tracks lastSentSeq, and a ball is
 * sent only if seq > lastSentSeq. Steps 6 and 7 run with no `await` between
 * them, so no message can slip in between flushing and going live (Node.js
 * runs one piece of JavaScript at a time).
 */

type Mode = 'replaying' | 'live';

interface Client {
  ws: WebSocket;
  matchId: string;
  mode: Mode;
  lastSentSeq: number;
  buffer: WsServerMessage[];
  alive: boolean;
}

const REPLAY_PAGE_SIZE = 500;
const MAX_BUFFERED_MESSAGES = 10_000; // a client stuck replaying this long is dropped
const MAX_SOCKET_BACKLOG_BYTES = 1_000_000; // slow consumer protection
const HEARTBEAT_MS = 30_000;

export class MatchHub {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  private readonly rooms = new Map<string, Set<Client>>();
  private heartbeat: NodeJS.Timeout | null = null;

  /** Takes over HTTP "upgrade" requests for /ws on the given server. */
  attach(server: Server): void {
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        void this.onConnection(ws, url.searchParams);
      });
    });

    // Detect dead connections (phone lost signal without closing the socket).
    this.heartbeat = setInterval(() => {
      for (const room of this.rooms.values()) {
        for (const client of room) {
          if (!client.alive) {
            client.ws.terminate();
            continue;
          }
          client.alive = false;
          client.ws.ping();
        }
      }
    }, HEARTBEAT_MS);
    this.heartbeat.unref();
  }

  /** Number of connected clients, optionally for one match. */
  clientCount(matchId?: string): number {
    if (matchId) return this.rooms.get(matchId)?.size ?? 0;
    let total = 0;
    for (const room of this.rooms.values()) total += room.size;
    return total;
  }

  /** Fan out a message to every client watching a match. */
  publish(matchId: string, message: WsServerMessage): void {
    const room = this.rooms.get(matchId);
    if (!room) return;
    // Serialise once for all clients, not once per client.
    const json = JSON.stringify(message);
    for (const client of room) {
      if (client.mode === 'replaying') {
        client.buffer.push(message);
        if (client.buffer.length > MAX_BUFFERED_MESSAGES) client.ws.close(1013, 'Replay too slow, reconnect');
      } else {
        this.deliver(client, message, json);
      }
    }
  }

  close(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const room of this.rooms.values()) for (const c of room) c.ws.terminate();
    this.rooms.clear();
    this.wss.close();
  }

  // ------------------------------------------------------------ connection lifecycle

  private async onConnection(ws: WebSocket, params: URLSearchParams): Promise<void> {
    const matchId = params.get('matchId') ?? '';
    const sinceRaw = params.get('since') ?? '0';
    const since = /^\d+$/.test(sinceRaw) ? Number(sinceRaw) : NaN;
    if (!matchId || !Number.isSafeInteger(since)) {
      this.rejectSocket(ws, 'BAD_REQUEST', 'Use /ws?matchId=<id>&since=<non-negative integer>');
      return;
    }

    // Step 1-2: register FIRST, in replaying mode. Live messages now buffer.
    const client: Client = { ws, matchId, mode: 'replaying', lastSentSeq: since, buffer: [], alive: true };
    this.join(client);
    ws.on('pong', () => (client.alive = true));
    ws.on('close', () => this.leave(client));
    ws.on('error', (err) => console.error('[ws] socket error:', err.message));
    // Clients don't need to send anything; ignore input (prevents abuse).
    ws.on('message', () => undefined);

    try {
      // Step 3: high-water mark, read AFTER registration.
      const match = await prisma.match.findUnique({ where: { id: matchId }, select: { lastSeq: true } });
      if (!match) {
        this.leave(client);
        this.rejectSocket(ws, 'MATCH_NOT_FOUND', `Match "${matchId}" not found`);
        return;
      }
      const highWater = match.lastSeq;
      this.sendDirect(client, { type: 'hello', matchId, since, highWater });

      // Steps 4-5: replay committed history (since, highWater] in pages, ascending.
      let cursor = since;
      let replayed = 0;
      while (cursor < highWater && ws.readyState === WebSocket.OPEN) {
        const page = await getBallsAfter(matchId, cursor, REPLAY_PAGE_SIZE, highWater);
        if (page.length === 0) break; // nothing left in range
        for (const ball of page) {
          if (this.deliver(client, { type: 'ball', ...ball })) replayed += 1;
        }
        cursor = page[page.length - 1]!.seq;
      }

      // Steps 6-7: flush buffered live messages, then go live. NO await from here on.
      for (const message of client.buffer) {
        if (this.deliver(client, message) && message.type === 'ball') replayed += 1;
      }
      client.buffer = [];
      client.mode = 'live';
      this.sendDirect(client, { type: 'replay_complete', lastSeq: client.lastSentSeq, replayed });
    } catch (err) {
      console.error('[ws] replay failed:', err);
      this.leave(client);
      // 1011 = server error: the client should reconnect with its last seq.
      ws.close(1011, 'Replay failed, reconnect');
    }
  }

  /**
   * Sends one message if appropriate. Balls are sent only if their seq is
   * newer than the last one this client received: the duplicate filter.
   * Returns true if the message was actually sent.
   */
  private deliver(client: Client, message: WsServerMessage, json?: string): boolean {
    if (message.type === 'ball') {
      if (message.seq <= client.lastSentSeq) return false;
      client.lastSentSeq = message.seq;
    }
    return this.sendRaw(client, json ?? JSON.stringify(message));
  }

  private sendDirect(client: Client, message: WsServerMessage): void {
    this.sendRaw(client, JSON.stringify(message));
  }

  private sendRaw(client: Client, json: string): boolean {
    const { ws } = client;
    if (ws.readyState !== WebSocket.OPEN) return false;
    if (ws.bufferedAmount > MAX_SOCKET_BACKLOG_BYTES) {
      // The client can't keep up; drop it rather than buffer unbounded memory.
      // It will reconnect with its last seq and catch up through replay.
      ws.terminate();
      return false;
    }
    ws.send(json);
    return true;
  }

  private rejectSocket(ws: WebSocket, code: string, message: string) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'error', code, message }));
    ws.close(1008, code); // 1008 = policy violation (bad request)
  }

  private join(client: Client) {
    let room = this.rooms.get(client.matchId);
    if (!room) {
      room = new Set();
      this.rooms.set(client.matchId, room);
    }
    room.add(client);
  }

  private leave(client: Client) {
    const room = this.rooms.get(client.matchId);
    if (!room) return;
    room.delete(client);
    if (room.size === 0) this.rooms.delete(client.matchId);
  }
}
