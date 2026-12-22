import express from 'express';
import cors from 'cors';
import { env } from './config/env';
import { healthRouter } from './routes/health.routes';
import { errorHandler, notFoundHandler } from './middleware/errors';

/**
 * Builds the Express app without starting a server.
 * Tests import this and call it through Supertest, so no port is opened;
 * index.ts is the only file that actually listens.
 */
export function createApp() {
  const app = express();

  // Render sits behind a proxy; this makes req.ip the real client IP.
  app.set('trust proxy', 1);

  app.use(
    cors({
      origin: env.corsOrigins,
      credentials: false, // Auth uses a Bearer header, not cookies.
    }),
  );
  app.use(express.json({ limit: '16kb' }));

  app.use('/api/health', healthRouter);

  // Must come after every route.
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
