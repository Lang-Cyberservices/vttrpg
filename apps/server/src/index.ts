import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db/client.js';
import { createRedis } from './redis.js';

const config = loadConfig();
const dbHandle = createDb(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
redis.on('error', () => {
  /* o /health reporta; evita derrubar o processo */
});
await redis.connect().catch(() => undefined);

const app = await buildApp({ config, db: dbHandle.db, redis });
app.addHook('onClose', async () => {
  redis.disconnect();
  await dbHandle.close();
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.log.info(`${signal} recebido, encerrando...`);
    void app.close().then(() => process.exit(0));
  });
}

try {
  await app.listen({ host: config.HOST, port: config.PORT });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
