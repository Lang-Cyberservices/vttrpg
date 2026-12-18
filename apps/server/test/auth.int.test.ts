import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, startTestServer, type TestServer } from './helpers.js';

describe('contas e sessões', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startTestServer();
  });
  afterAll(() => server?.close());

  const email = 'ana@test.local';
  const password = 'senha-forte-123';

  it('cadastro cria a conta e já abre a sessão', async () => {
    const c = new Client(server.baseUrl);
    const res = await c.post('/auth/register', {
      email: 'ANA@test.local ',
      displayName: 'Ana',
      password,
    });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email, displayName: 'Ana', isAdmin: false });
    expect(res.body.user).not.toHaveProperty('passwordHash');
    expect(c.cookie).toMatch(/^vtt_sid=/);
    expect((await c.get('/auth/me')).body.user.email).toBe(email);
  });

  it('e-mail duplicado é 409; senha curta é 400', async () => {
    const c = new Client(server.baseUrl);
    expect((await c.post('/auth/register', { email, displayName: 'X', password })).status).toBe(
      400,
    );
    expect((await c.post('/auth/register', { email, displayName: 'Ana 2', password })).status).toBe(
      409,
    );
    expect(
      (
        await c.post('/auth/register', {
          email: 'b@test.local',
          displayName: 'Bia',
          password: '123',
        })
      ).status,
    ).toBe(400);
  });

  it('login, me e logout', async () => {
    const c = new Client(server.baseUrl);
    expect((await c.get('/auth/me')).status).toBe(401);
    expect((await c.post('/auth/login', { email, password: 'errada' })).status).toBe(401);
    const ok = await c.post('/auth/login', { email, password });
    expect(ok.status).toBe(200);
    expect((await c.get('/auth/me')).status).toBe(200);
    await c.post('/auth/logout');
    expect((await c.get('/auth/me')).status).toBe(401);
  });

  it('a sessão fica no Redis só como hash do token', async () => {
    const c = new Client(server.baseUrl);
    await c.post('/auth/login', { email, password });
    const token = c.cookie.split('=')[1]!;
    const keys = await server.ctx.redis.keys('sess:*');
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.some((k) => k.includes(token))).toBe(false);
  });

  it('limita tentativas de login (10 por 15 min)', async () => {
    const c = new Client(server.baseUrl);
    for (let i = 0; i < 10; i++) {
      expect(
        (await c.post('/auth/login', { email: 'bruto@test.local', password: 'x' })).status,
      ).toBe(401);
    }
    expect((await c.post('/auth/login', { email: 'bruto@test.local', password: 'x' })).status).toBe(
      429,
    );
  });

  it('bloqueia requisições que alteram estado vindas de outra origem (CSRF)', async () => {
    const res = await fetch(server.baseUrl + '/auth/login', {
      method: 'POST',
      headers: { origin: 'https://malicioso.example', 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    expect(res.status).toBe(403);
  });

  it('cadastro pode ser desligado', async () => {
    const closed = await startTestServer({ ALLOW_REGISTRATION: 'false' });
    try {
      const c = new Client(closed.baseUrl);
      const res = await c.post('/auth/register', {
        email: 'z@test.local',
        displayName: 'Zé',
        password,
      });
      expect(res.status).toBe(403);
    } finally {
      await closed.close();
    }
  });
});
