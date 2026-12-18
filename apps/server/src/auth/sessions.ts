import { createHash, randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';

/**
 * Sessões opacas no Redis. O cookie carrega um token aleatório de 256 bits;
 * no Redis guardamos só o hash SHA-256 dele, para que um dump do Redis não
 * permita sequestrar sessões.
 */
export const SESSION_COOKIE = 'vtt_sid';

const key = (token: string) => `sess:${createHash('sha256').update(token).digest('hex')}`;
const userIndex = (userId: number) => `user-sessions:${userId}`;

export class SessionStore {
  constructor(
    private readonly redis: Redis,
    private readonly ttlSeconds: number,
  ) {}

  async create(userId: number): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    const k = key(token);
    await this.redis
      .multi()
      .set(k, String(userId), 'EX', this.ttlSeconds)
      .sadd(userIndex(userId), k)
      .expire(userIndex(userId), this.ttlSeconds)
      .exec();
    return token;
  }

  /** Devolve o userId e renova a validade (sessão deslizante). */
  async resolve(token: string | undefined): Promise<number | null> {
    if (!token || token.length > 100) return null;
    const k = key(token);
    const value = await this.redis.get(k);
    if (!value) return null;
    await this.redis.expire(k, this.ttlSeconds);
    return Number(value);
  }

  async destroy(token: string | undefined): Promise<void> {
    if (!token) return;
    const k = key(token);
    const userId = await this.redis.get(k);
    await this.redis.del(k);
    if (userId) await this.redis.srem(userIndex(Number(userId)), k);
  }

  /** Encerra todas as sessões do usuário (ex.: troca de senha). */
  async destroyAll(userId: number): Promise<void> {
    const keys = await this.redis.smembers(userIndex(userId));
    if (keys.length) await this.redis.del(...keys);
    await this.redis.del(userIndex(userId));
  }
}
