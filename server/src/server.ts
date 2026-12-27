import { createServer, type Server } from 'node:http';
import type { Express } from 'express';
import type { ChatMessageDto } from '@krikbuzz/shared';
import { createApp } from './app';
import { bus } from './events/bus';
import { MatchHub } from './realtime/hub';
import { connectFeedToHub } from './realtime/feedToHub';
import { CommentaryWorker } from './workers/commentaryWorker';
import { startPredictionScorer } from './workers/predictionScorer';
import { startInningsSummaryWorker } from './workers/inningsSummaryWorker';

export interface AppServer {
  app: Express;
  httpServer: Server;
  hub: MatchHub;
  commentary: CommentaryWorker | null;
  close(): Promise<void>;
}

export interface AppServerOptions {
  /** Start the AI commentary worker (default true). */
  commentary?: boolean;
  /** Score predictions when overs end (default true). */
  scoring?: boolean;
  /** Write an AI innings summary when an innings ends (default true). */
  summaries?: boolean;
}

/**
 * Wires the pieces together: Express app + HTTP server + WebSocket hub, and
 * the bus subscriptions (balls, chat, commentary, prediction scoring) that
 * feed the hub. Does NOT listen and does NOT start the simulator, so tests can
 * build a full server and drive balls themselves.
 */
export function createAppServer(opts: AppServerOptions = {}): AppServer {
  const app = createApp();
  const httpServer = createServer(app);
  const hub = new MatchHub();
  hub.attach(httpServer);

  const stops: Array<() => void> = [connectFeedToHub(hub)];

  const onChat = (message: ChatMessageDto) => hub.publish(message.matchId, { type: 'chat', message });
  bus.on('chat', onChat);
  stops.push(() => bus.off('chat', onChat));

  let commentary: CommentaryWorker | null = null;
  if (opts.commentary ?? true) {
    commentary = new CommentaryWorker({
      viewerCount: (matchId) => hub.clientCount(matchId),
      onCommentary: (matchId, line) => hub.publish(matchId, { type: 'commentary', ...line }),
    });
    commentary.start();
    stops.push(() => commentary?.stop());
  }

  if (opts.scoring ?? true) stops.push(startPredictionScorer(hub));
  if (opts.summaries ?? true) stops.push(startInningsSummaryWorker(hub));

  return {
    app,
    httpServer,
    hub,
    commentary,
    async close() {
      for (const stop of stops) stop();
      hub.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
