import { createServer } from 'node:http';
import { env } from './config/env';
import { createApp } from './app';

/**
 * Process entry point. Kept thin on purpose:
 * create the app, wrap it in a plain HTTP server, listen.
 * We use a plain http.Server (not app.listen) because in Phase 5 the
 * WebSocket hub attaches to this same server at /ws.
 */
const app = createApp();
const server = createServer(app);

server.listen(env.PORT, () => {
  console.log(`[server] listening on http://localhost:${env.PORT} (${env.NODE_ENV})`);
});

// Render sends SIGTERM on redeploy: stop accepting connections, then exit.
function shutdown(signal: string) {
  console.log(`[server] ${signal} received, shutting down`);
  server.close(() => process.exit(0));
  // Force exit if something keeps the server open too long.
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
