import { useEffect, useRef, useState } from 'react';
import type { BallDto, ChatMessageDto, InningsReportDto, LeaderboardEntry, WsInningsEndMessage, WsOverScoredMessage, WsServerMessage } from '@krikbuzz/shared';
import { WS_URL } from '../lib/config';

export type ConnectionStatus = 'connecting' | 'replaying' | 'live' | 'reconnecting' | 'offline';

export interface MatchSocketState {
  status: ConnectionStatus;
  balls: BallDto[]; // most recent last, capped
  lastSeq: number;
  commentary: Record<number, { text: string; source: 'ai' | 'fallback' }>;
  chat: ChatMessageDto[];
  leaderboard: LeaderboardEntry[] | null; // null until the first live push
  inningsEnd: WsInningsEndMessage | null;
  overScored: WsOverScoredMessage | null;
  inningsSummary: InningsReportDto | null; // G2: arrives shortly after innings_end
  reconnects: number;
}

const MAX_BALLS = 120;

/**
 * Live connection to /ws?matchId=<id>&since=<lastSeq>.
 *
 * Client half of the reconnect contract:
 *  - remembers the last seq it PROCESSED (a ref, so it survives re-renders)
 *  - reconnects with since=<that seq>, with exponential backoff + jitter
 *  - ignores any ball with seq <= last processed (belt and braces: the server
 *    already guarantees no duplicates)
 *  - reconnects immediately when the browser comes back online
 */
export function useMatchSocket(matchId: string, initialSince: number | null): MatchSocketState {
  const [state, setState] = useState<MatchSocketState>({
    status: 'connecting',
    balls: [],
    lastSeq: 0,
    commentary: {},
    chat: [],
    leaderboard: null,
    inningsEnd: null,
    overScored: null,
    inningsSummary: null,
    reconnects: 0,
  });
  const lastSeq = useRef(0);

  useEffect(() => {
    if (initialSince === null) return; // wait until we know where to start
    lastSeq.current = initialSince;
    let ws: WebSocket | null = null;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      setState((s) => ({ ...s, status: attempt === 0 ? 'connecting' : 'reconnecting' }));
      ws = new WebSocket(`${WS_URL}/ws?matchId=${encodeURIComponent(matchId)}&since=${lastSeq.current}`);

      ws.onmessage = (event) => {
        const msg = JSON.parse(event.data as string) as WsServerMessage;
        switch (msg.type) {
          case 'hello':
            setState((s) => ({ ...s, status: 'replaying' }));
            break;
          case 'replay_complete':
            attempt = 0;
            setState((s) => ({ ...s, status: 'live' }));
            break;
          case 'ball': {
            if (msg.seq <= lastSeq.current) return; // already processed
            lastSeq.current = msg.seq;
            const { type: _type, ...ball } = msg;
            setState((s) => ({
              ...s,
              lastSeq: msg.seq,
              balls: [...s.balls, ball].slice(-MAX_BALLS),
              commentary: ball.commentary
                ? { ...s.commentary, [ball.seq]: { text: ball.commentary, source: ball.commentarySource ?? 'fallback' } }
                : s.commentary,
            }));
            break;
          }
          case 'commentary':
            setState((s) => ({ ...s, commentary: { ...s.commentary, [msg.seq]: { text: msg.text, source: msg.source } } }));
            break;
          case 'chat':
            setState((s) =>
              s.chat.some((m) => m.id === msg.message.id) ? s : { ...s, chat: [...s.chat, msg.message].slice(-200) },
            );
            break;
          case 'leaderboard':
            setState((s) => ({ ...s, leaderboard: msg.leaderboard }));
            break;
          case 'innings_end':
            setState((s) => ({ ...s, inningsEnd: msg }));
            break;
          case 'innings_summary':
            setState((s) => ({ ...s, inningsSummary: msg.summary }));
            break;
          case 'over_scored':
            setState((s) => ({ ...s, overScored: msg }));
            break;
          case 'error':
            console.error('[ws] server error:', msg.code, msg.message);
            break;
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        attempt += 1;
        // 0.5s, 1s, 2s, 4s ... capped at 10s, plus jitter so 1000s of fans don't reconnect in lockstep.
        const delay = Math.min(10_000, 500 * 2 ** (attempt - 1)) + Math.random() * 500;
        setState((s) => ({ ...s, status: navigator.onLine ? 'reconnecting' : 'offline', reconnects: s.reconnects + 1 }));
        timer = setTimeout(connect, delay);
      };
    };

    const onOnline = () => {
      clearTimeout(timer);
      if (!ws || ws.readyState === WebSocket.CLOSED) connect();
    };
    const onOffline = () => setState((s) => ({ ...s, status: 'offline' }));

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    connect();

    return () => {
      disposed = true;
      clearTimeout(timer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      ws?.close();
    };
  }, [matchId, initialSince]);

  return state;
}
