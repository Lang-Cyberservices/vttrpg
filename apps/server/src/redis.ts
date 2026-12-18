import { Redis } from 'ioredis';

export function createRedis(url: string): Redis {
  return new Redis(url, {
    lazyConnect: true,
    // Falha rápido no health check em vez de enfileirar comandos para sempre.
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
  });
}
