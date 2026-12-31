import type { Server } from 'node:http';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { configureCloudinary } from './config/cloudinary';
import { buildCorsOptions } from './config/cors';
import {
  connectDatabase,
  disconnectDatabase,
  isDatabaseReady,
} from './config/db';
import { env } from './config/env';
import { API_PREFIX, API_ROUTES } from './constants/api-version';
import {
  errorHandlerMiddleware,
  notFoundMiddleware,
} from './middleware/error.middleware';
import { globalApiRateLimiter } from './middleware/rate-limit.middleware';
import { requestIdMiddleware } from './middleware/request-id.middleware';
import { sanitizeMiddleware } from './middleware/sanitize.middleware';
import { v1Router } from './routes/index';
import { registerDefaultAuthVerifier } from './services/auth.service';
import { logger } from './utils/logger';

export function createApp(): Express {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app.use(cors(buildCorsOptions()));
  app.use(requestIdMiddleware);
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));
  app.use(sanitizeMiddleware);

  registerDefaultAuthVerifier();
  configureCloudinary();

  app.get(API_ROUTES.HEALTH, (_req, res) => {
    res.status(200).json({
      success: true,
      data: {
        status: 'ok',
        service: 'apex-schooler-backend',
        environment: env.nodeEnv,
        uptimeSeconds: Math.round(process.uptime()),
        timestamp: new Date().toISOString(),
      },
    });
  });

  app.get(API_ROUTES.READY, (_req, res) => {
    const dbReady = isDatabaseReady();
    res.status(dbReady ? 200 : 503).json({
      success: dbReady,
      data: {
        ready: dbReady,
        database: dbReady ? 'connected' : 'disconnected',
        timezone: env.instituteTimezone,
      },
    });
  });

  app.use(API_PREFIX, globalApiRateLimiter, v1Router);

  app.use(notFoundMiddleware);
  app.use(errorHandlerMiddleware);

  return app;
}

async function startServer(): Promise<void> {
  await connectDatabase(env.mongodbUri);
  const app = createApp();

  const httpServer: Server = app.listen(env.port, () => {
    logger.info('SERVER', 'APEX SCHOOLER Backend started', {
      port: env.port,
      nodeEnv: env.nodeEnv,
      apiPrefix: API_PREFIX,
      instituteTimezone: env.instituteTimezone,
    });
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('SERVER', 'Graceful shutdown initiated', { signal });

    const forceTimer = setTimeout(() => {
      logger.error('SERVER', 'Forced exit after shutdown timeout');
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    httpServer.close(async () => {
      try {
        await disconnectDatabase();
        clearTimeout(forceTimer);
        logger.info('SERVER', 'Shutdown completed cleanly');
        process.exit(0);
      } catch (err) {
        logger.error('SERVER', 'Error during database disconnect', {
          error: err instanceof Error ? err.message : String(err),
        });
        process.exit(1);
      }
    });
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

if (require.main === module) {
  startServer().catch((error) => {
    logger.error('SERVER', 'Failed to bootstrap server', {
      error: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
  });
}
