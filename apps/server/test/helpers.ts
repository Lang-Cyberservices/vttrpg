import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { io as ioClient, type Socket } from 'socket.io-client';
import { loadConfig, type Config } from '../src/config.js';
import { runMigrations } from '../src/db/migrate.js';
import { createServer, type ServerHandle } from '../src/server.js';

// Sempre o banco de TESTE: nunca tocar no banco de dev.
export const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ?? 'mysql://root:123root4@localhost:3307/vttrpg_test';
if (!TEST_DB_URL.endsWith('_test')) throw new Error(`Banco de teste inesperado: ${TEST_DB_URL}`);

const baseRedis = process.env.REDIS_URL ?? 'redis://localhost:6380';
// Redis db 1 para testes, separado das sessões de dev (db 0).
export const TEST_REDIS_URL = baseRedis.replace(/\/\d+$/, '') + '/1';

export async function testConfig(overrides: Partial<NodeJS.ProcessEnv> = {}): Promise<Config> {
  return loadConfig({
    ...process.env,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    HOST: '127.0.0.1',
    PORT: '0',
    DATABASE_URL: TEST_DB_URL,
    REDIS_URL: TEST_REDIS_URL,
    STORAGE_DRIVER: 'local',
    LOCAL_STORAGE_DIR: await mkdtemp(join(tmpdir(), 'vttrpg-assets-')),
    PACKAGES_CACHE_DIR: await mkdtemp(join(tmpdir(), 'vttrpg-pkgcache-')),
    WEB_ORIGIN: 'http://localhost:5180',
    ...overrides,
  });
}

export interface TestServer extends ServerHandle {
  baseUrl: string;
  close: () => Promise<void>;
}

/** Sobe um servidor real numa porta livre, com o banco de teste limpo. */
export async function startTestServer(
  overrides: Partial<NodeJS.ProcessEnv> = {},
): Promise<TestServer> {
  await runMigrations(TEST_DB_URL);
  const handle = await createServer(await testConfig(overrides));
  await resetDatabase(handle);
  await handle.ctx.redis.flushdb();
  // Pacotes instalados por um teste anterior somem com o banco limpo.
  await handle.ctx.packages.reload();
  await handle.app.listen({ host: '127.0.0.1', port: 0 });
  const address = handle.app.server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  // Fecha também conexões keep-alive ainda abertas: o teste não espera o timeout delas.
  const close = async () => {
    const closing = handle.app.close();
    handle.app.server.closeAllConnections();
    await closing;
  };
  return { ...handle, baseUrl: `http://127.0.0.1:${port}`, close };
}

export async function resetDatabase(handle: ServerHandle): Promise<void> {
  const [rows] = (await handle.ctx.db.execute(
    sql`SELECT table_name AS name FROM information_schema.tables
        WHERE table_schema = DATABASE() AND table_name <> '__drizzle_migrations'`,
  )) as unknown as [{ name: string }[]];
  await handle.ctx.db.execute(sql`SET FOREIGN_KEY_CHECKS = 0`);
  for (const { name } of rows) await handle.ctx.db.execute(sql.raw(`TRUNCATE TABLE \`${name}\``));
  await handle.ctx.db.execute(sql`SET FOREIGN_KEY_CHECKS = 1`);
}

/** Cliente HTTP com "pote" de cookies, como um navegador. */
export class Client {
  cookie = '';
  constructor(private readonly baseUrl: string) {}

  async request<T = any>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: T }> {
    const headers: Record<string, string> = { origin: 'http://localhost:5180' };
    if (this.cookie) headers.cookie = this.cookie;
    let payload: RequestInit['body'];
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(this.baseUrl + path, { method, headers, body: payload });
    const setCookie = res.headers.getSetCookie();
    for (const c of setCookie) {
      const [pair] = c.split(';');
      if (pair?.startsWith('vtt_sid=')) this.cookie = pair.endsWith('=') ? '' : pair;
    }
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as T) : (undefined as T) };
  }

  /** Requisição sem interpretar a resposta (downloads binários). */
  async raw(method: string, path: string, body?: FormData): Promise<Response> {
    const headers: Record<string, string> = { origin: 'http://localhost:5180' };
    if (this.cookie) headers.cookie = this.cookie;
    return fetch(this.baseUrl + path, { method, headers, body });
  }

  get = <T = any>(p: string) => this.request<T>('GET', p);
  post = <T = any>(p: string, b?: unknown) => this.request<T>('POST', p, b ?? {});
  patch = <T = any>(p: string, b?: unknown) => this.request<T>('PATCH', p, b);
  del = <T = any>(p: string) => this.request<T>('DELETE', p);

  /** Abre um socket autenticado com o cookie desta sessão. */
  async socket(): Promise<Socket> {
    const s = ioClient(this.baseUrl, {
      path: '/socket.io',
      transports: ['websocket'],
      extraHeaders: { cookie: this.cookie },
      reconnection: false,
    });
    await new Promise<void>((resolve, reject) => {
      s.once('connect', () => resolve());
      s.once('connect_error', reject);
    });
    return s;
  }
}

let counter = 0;
export async function registerUser(
  baseUrl: string,
  name = 'User',
): Promise<Client & { userId: number }> {
  const client = new Client(baseUrl) as Client & { userId: number };
  const n = ++counter;
  const res = await client.post('/auth/register', {
    email: `${name.toLowerCase()}${n}-${Date.now()}@test.local`,
    displayName: `${name} ${n}`,
    password: 'senha-super-secreta',
  });
  if (res.status !== 201) throw new Error(`registro falhou: ${JSON.stringify(res.body)}`);
  client.userId = res.body.user.id;
  return client;
}

/** Espera um evento do socket (com timeout) e devolve o payload. */
export function nextEvent<T = any>(socket: Socket, event: string, timeoutMs = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout esperando ${event}`)), timeoutMs);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

/** Garante que um evento NÃO chega dentro da janela. */
export function noEvent(socket: Socket, event: string, windowMs = 300): Promise<void> {
  return new Promise((resolve, reject) => {
    const handler = (payload: unknown) => {
      clearTimeout(timer);
      reject(new Error(`evento inesperado ${event}: ${JSON.stringify(payload)}`));
    };
    const timer = setTimeout(() => {
      socket.off(event, handler);
      resolve();
    }, windowMs);
    socket.once(event, handler);
  });
}

/** PNG 2x3 válido para testes de imagem. */
export const TEST_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEUlEQVR4nGP4z8DwH4QZMBgAoXkL9U3EmgcAAAAASUVORK5CYII=',
  'base64',
);

export function imageForm(buffer: Buffer = TEST_PNG, name = 'imagem.png'): FormData {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: 'image/png' }), name);
  return form;
}

/** Atalhos de socket com ack: `ack` devolve a resposta crua, `ok` exige sucesso. */
export type AckResult<T> = { ok: true; data: T } | { ok: false; error: string; message: string };
export async function ack<T = any>(s: Socket, event: string, payload: unknown = {}) {
  return (await s.timeout(5000).emitWithAck(event, payload)) as AckResult<T>;
}
export async function ok<T = any>(s: Socket, event: string, payload: unknown = {}): Promise<T> {
  const res = await ack<T>(s, event, payload);
  if (!res.ok) throw new Error(`${event} falhou: ${res.error} ${res.message}`);
  return res.data;
}
