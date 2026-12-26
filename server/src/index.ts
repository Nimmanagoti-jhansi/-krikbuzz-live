import { DEMO_MATCH_ID } from '@krikbuzz/shared';
import { env } from './config/env';
import { prisma } from './db/prisma';
import { createAppServer } from './server';
import { ensureDemoMatch } from './services/match.service';
import { startSimulator, stopAllSimulators } from './simulator/simulator';

/**
 * Process entry point: build the server, make sure the demo match exists,
 * listen, and start the always-live simulator (independent of any browser).
 */
async function main() {
  const server = createAppServer();
  await ensureDemoMatch();

  server.httpServer.listen(env.PORT, () => {
    console.log(`[server] listening on http://localhost:${env.PORT} (${env.NODE_ENV}), WebSocket at /ws`);
  });

  if (env.SIMULATOR_ENABLED) startSimulator(DEMO_MATCH_ID, env.SIMULATOR_INTERVAL_MS);

  // Render sends SIGTERM on redeploy: release the simulator lease first so
  // the new instance starts bowling immediately, then close everything.
  let shuttingDown = false;
  async function shutdown(signal: string) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] ${signal} received, shutting down`);
    setTimeout(() => process.exit(1), 10_000).unref(); // hard stop if something hangs
    await stopAllSimulators();
    await server.close();
    await prisma.$disconnect();
    process.exit(0);
  }
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  console.error('[server] failed to start:', err);
  process.exit(1);
});
