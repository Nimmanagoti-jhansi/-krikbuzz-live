import { createServer, type Server } from 'node:http';
import type { Express } from 'express';
import { createApp } from './app';
import { MatchHub } from './realtime/hub';
import { connectFeedToHub } from './realtime/feedToHub';

export interface AppServer {
  app: Express;
  httpServer: Server;
  hub: MatchHub;
  close(): Promise<void>;
}

/**
 * Wires the pieces together: Express app + HTTP server + WebSocket hub + the
 * bus subscription that feeds the hub. Does NOT listen and does NOT start the
 * simulator, so tests can build a full server and drive balls themselves.
 */
export function createAppServer(): AppServer {
  const app = createApp();
  const httpServer = createServer(app);
  const hub = new MatchHub();
  hub.attach(httpServer);
  const unsubscribe = connectFeedToHub(hub);

  return {
    app,
    httpServer,
    hub,
    async close() {
      unsubscribe();
      hub.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
