import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import type { Config } from './config.js';
import type { Database } from './db/client.js';
import { registerHealthRoutes } from './routes/health.js';

export const VERSION = '0.0.0';

export interface AppDeps {
  config: Config;
  db: Database;
  redis: Redis;
}

export async function buildApp({ config, db, redis }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      config.NODE_ENV === 'development'
        ? { level: config.LOG_LEVEL, transport: { target: 'pino-pretty' } }
        : { level: config.LOG_LEVEL },
  });

  await app.register(cors, { origin: config.WEB_ORIGIN, credentials: true });
  registerHealthRoutes(app, { db, redis, version: VERSION });

  return app;
}
