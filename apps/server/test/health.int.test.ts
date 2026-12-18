import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { HealthResponseSchema } from '@vttrpg/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDb, type DbHandle } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { createRedis } from '../src/redis.js';

// Sempre o banco de TESTE: nunca tocar no banco de dev.
const testDbUrl =
  process.env.TEST_DATABASE_URL ?? 'mysql://root:123root4@localhost:3307/vttrpg_test';
if (!testDbUrl.endsWith('_test')) throw new Error(`Banco de teste inesperado: ${testDbUrl}`);

const config = loadConfig({
  ...process.env,
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: testDbUrl,
});

describe('GET /health (integração com MySQL e Redis)', () => {
  let app: FastifyInstance;
  let dbHandle: DbHandle;
  const redis = createRedis(config.REDIS_URL);

  beforeAll(async () => {
    await runMigrations(testDbUrl);
    dbHandle = createDb(testDbUrl);
    await redis.connect();
    app = await buildApp({ config, db: dbHandle.db, redis });
  });

  afterAll(async () => {
    await app?.close();
    redis.disconnect();
    await dbHandle?.close();
  });

  it('responde ok quando MySQL e Redis estão de pé', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    const body = HealthResponseSchema.parse(res.json());
    expect(body.status).toBe('ok');
    expect(body.checks.mysql.status).toBe('ok');
    expect(body.checks.redis.status).toBe('ok');
  });

  it('as migrações criaram as tabelas do núcleo', async () => {
    const [rows] = (await dbHandle.db.execute(
      sql`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()`,
    )) as unknown as [{ name: string }[]];
    const names = rows.map((r) => r.name);
    expect(names).toEqual(expect.arrayContaining(['users', 'campaigns', 'campaign_members']));
  });

  it('migrar de novo é idempotente', async () => {
    await expect(runMigrations(testDbUrl)).resolves.toBeUndefined();
  });

  it('responde 503 quando o Redis cai', async () => {
    const deadRedis = createRedis('redis://localhost:1');
    deadRedis.on('error', () => undefined);
    const degraded = await buildApp({ config, db: dbHandle.db, redis: deadRedis });
    try {
      const res = await degraded.inject({ method: 'GET', url: '/health' });
      expect(res.statusCode).toBe(503);
      const body = HealthResponseSchema.parse(res.json());
      expect(body.status).toBe('degraded');
      expect(body.checks.mysql.status).toBe('ok');
      expect(body.checks.redis.status).toBe('error');
    } finally {
      await degraded.close();
      deadRedis.disconnect();
    }
  });
});
