import { sql } from 'drizzle-orm';
import { HealthResponseSchema } from '@vttrpg/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { createRedis } from '../src/redis.js';
import { startTestServer, TEST_DB_URL, type TestServer } from './helpers.js';

describe('GET /health (integração com MariaDB e Redis)', () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startTestServer();
  });
  afterAll(() => server?.close());

  it('responde ok quando MariaDB e Redis estão de pé', async () => {
    const res = await server.app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    const body = HealthResponseSchema.parse(res.json());
    expect(body.status).toBe('ok');
    expect(body.checks.database.status).toBe('ok');
    expect(body.checks.redis.status).toBe('ok');
  });

  it('as migrações criaram as tabelas', async () => {
    const [rows] = (await server.ctx.db.execute(
      sql`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()`,
    )) as unknown as [{ name: string }[]];
    expect(rows.map((r) => r.name)).toEqual(
      expect.arrayContaining([
        'users',
        'campaigns',
        'campaign_members',
        'campaign_invites',
        'assets',
        'scenes',
        'tokens',
        'chat_messages',
      ]),
    );
  });

  it('migrar de novo é idempotente', async () => {
    await expect(runMigrations(TEST_DB_URL)).resolves.toBeUndefined();
  });

  it('responde 503 quando o Redis cai', async () => {
    const deadRedis = createRedis('redis://localhost:1');
    deadRedis.on('error', () => undefined);
    const degraded = await buildApp({ ...server.ctx, redis: deadRedis });
    try {
      const res = await degraded.inject({ method: 'GET', url: '/health' });
      expect(res.statusCode).toBe(503);
      const body = HealthResponseSchema.parse(res.json());
      expect(body.status).toBe('degraded');
      expect(body.checks.database.status).toBe('ok');
      expect(body.checks.redis.status).toBe('error');
    } finally {
      await degraded.close();
      deadRedis.disconnect();
    }
  });
});
