import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { SessionStore } from './auth/sessions.js';
import type { Config } from './config.js';
import type { AppContext } from './context.js';
import { createDb } from './db/client.js';
import { attachRealtime } from './realtime/io.js';
import type { IoServer } from './realtime/types.js';
import { createRedis } from './redis.js';
import { createStorage } from './storage/storage.js';
import { PackageManager } from './packages/manager.js';

export interface ServerHandle {
  app: FastifyInstance;
  io: IoServer;
  ctx: AppContext;
}

/** Monta tudo (banco, Redis, storage, HTTP e tempo real). Usado pelo index e pelos testes. */
export async function createServer(config: Config): Promise<ServerHandle> {
  const dbHandle = createDb(config.DATABASE_URL);
  const redis = createRedis(config.REDIS_URL);
  redis.on('error', () => {
    /* o /health reporta; evita derrubar o processo */
  });
  await redis.connect().catch(() => undefined);

  const storage = await createStorage(config);
  const packages = new PackageManager({ config, db: dbHandle.db, redis, storage });
  const set = await packages.load();
  const ctx: AppContext = {
    config,
    db: dbHandle.db,
    redis,
    sessions: new SessionStore(redis, config.SESSION_TTL_DAYS * 24 * 3600),
    storage,
    ...set,
    packages,
  };
  packages.attach(ctx);

  const app = await buildApp(ctx);
  packages.log = (msg) => app.log.warn(msg);
  const io = await attachRealtime(app, ctx);
  app.addHook('onClose', async () => {
    packages.close();
    redis.disconnect();
    await dbHandle.close();
  });
  return { app, io, ctx };
}
