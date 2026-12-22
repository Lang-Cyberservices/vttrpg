import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { DependencyStatus, HealthResponse } from '@vttrpg/shared';
import type { Redis } from 'ioredis';
import type { Database } from '../db/client.js';

const startedAt = Date.now();

async function check(fn: () => Promise<unknown>, timeoutMs = 2000): Promise<DependencyStatus> {
  const t0 = performance.now();
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs)),
    ]);
    return { status: 'ok', latencyMs: Math.round(performance.now() - t0) };
  } catch (err) {
    return { status: 'error', error: err instanceof Error ? err.message : String(err) };
  }
}

export function registerHealthRoutes(
  app: FastifyInstance,
  deps: { db: Database; redis: Redis; version: string },
): void {
  app.get('/health', async (_req, reply): Promise<HealthResponse> => {
    const [database, redis] = await Promise.all([
      check(() => deps.db.execute(sql`SELECT 1`)),
      check(() => deps.redis.ping()),
    ]);
    const ok = database.status === 'ok' && redis.status === 'ok';
    reply.code(ok ? 200 : 503);
    return {
      status: ok ? 'ok' : 'degraded',
      version: deps.version,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      checks: { database, redis },
    };
  });
}
