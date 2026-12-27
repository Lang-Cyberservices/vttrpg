import type { Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  nextEvent,
  ok,
  registerUser,
  startTestServer,
  type Client,
  type TestServer,
} from './helpers.js';

type U = Client & { userId: number };

/** API pública HTTP v1 com tokens pessoais (RN-110, RN-115). */
describe('API v1', () => {
  let server: TestServer;
  let gm: U, alice: U;
  let gmS: Socket, aliceS: Socket;
  let campaignId: number, otherCampaignId: number;
  let readSecret: string, chatSecret: string;

  const v1 = async (secret: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (secret) headers.authorization = `Bearer ${secret}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(server.baseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  };

  beforeAll(async () => {
    server = await startTestServer();
    gm = await registerUser(server.baseUrl, 'Mestre');
    alice = await registerUser(server.baseUrl, 'Alice');
    campaignId = (await gm.post('/campaigns', { theater: false, name: 'API', systemId: 'srd5' }))
      .body.campaign.id;
    otherCampaignId = (
      await alice.post('/campaigns', { theater: false, name: 'Outra', systemId: 'srd5' })
    ).body.campaign.id;
    const code = (await gm.post(`/campaigns/${campaignId}/invites`, {})).body.invite.code;
    await alice.post(`/invites/${code}/accept`);
    [gmS, aliceS] = await Promise.all([gm.socket(), alice.socket()]);
    for (const s of [gmS, aliceS]) await ok(s, 'campaign:join', { campaignId });
    await ok(aliceS, 'actor:create', { name: 'Lyra' });
  });

  afterAll(async () => {
    for (const s of [gmS, aliceS]) s?.disconnect();
    await server?.close();
  });

  it('cria tokens pela conta; o segredo aparece uma vez só', async () => {
    const res = await alice.post('/me/tokens', { name: 'Leitura', scopes: ['read'] });
    expect(res.status).toBe(201);
    readSecret = res.body.secret;
    expect(readSecret).toMatch(/^vtt_[0-9a-f]{12}_/);
    expect(res.body.token).toMatchObject({ name: 'Leitura', scopes: ['read'], campaignId: null });
    const list = await alice.get('/me/tokens');
    expect(list.body).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(readSecret);
    expect(
      (await alice.post('/me/tokens', { name: 'X', scopes: ['read'], campaignId: 999999 })).status,
    ).toBe(400);
    chatSecret = (
      await alice.post('/me/tokens', { name: 'Chat', scopes: ['read', 'chat'], campaignId })
    ).body.secret;
  });

  it('só aceita o token Bearer em /v1 (nem cookie, nem token falso)', async () => {
    expect((await v1(null, 'GET', '/v1/me')).status).toBe(401);
    expect((await v1('vtt_000000000000_' + 'a'.repeat(43), 'GET', '/v1/me')).status).toBe(401);
    // A sessão do navegador não vale na API pública.
    const cookie = await fetch(server.baseUrl + '/v1/me', { headers: { cookie: alice.cookie } });
    expect(cookie.status).toBe(401);
    // E o token não vale nas rotas do navegador.
    const browser = await fetch(server.baseUrl + '/campaigns', {
      headers: { authorization: `Bearer ${readSecret}` },
    });
    expect(browser.status).toBe(401);
    const me = await v1(readSecret, 'GET', '/v1/me');
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ id: alice.userId, token: { scopes: ['read'] } });
    expect((await v1(null, 'GET', '/v1')).body.apiVersion).toBe('1.0.0');
  });

  it('lista campanhas e chama a API pública com as permissões do dono', async () => {
    const all = await v1(readSecret, 'GET', '/v1/campaigns');
    expect(all.body.map((c: any) => c.id).sort()).toEqual([campaignId, otherCampaignId].sort());
    const limited = await v1(chatSecret, 'GET', '/v1/campaigns');
    expect(limited.body.map((c: any) => c.id)).toEqual([campaignId]);

    const actors = await v1(readSecret, 'POST', `/v1/campaigns/${campaignId}/call/actors.list`);
    expect(actors.status).toBe(200);
    expect(actors.body.data.map((a: any) => a.name)).toEqual(['Lyra']);
    // Escopo errado, nome fora do catálogo, campanha fora do token.
    expect(
      (await v1(readSecret, 'POST', `/v1/campaigns/${campaignId}/call/chat.send`, { text: 'oi' }))
        .status,
    ).toBe(403);
    expect(
      (await v1(readSecret, 'POST', `/v1/campaigns/${campaignId}/call/campaign.delete`)).status,
    ).toBe(404);
    expect(
      (await v1(chatSecret, 'POST', `/v1/campaigns/${otherCampaignId}/call/actors.list`)).status,
    ).toBe(403);
    // Regras de sempre: jogador não cria token na camada do mestre etc. Aqui: dados inválidos.
    expect(
      (await v1(chatSecret, 'POST', `/v1/campaigns/${campaignId}/call/chat.send`, {})).status,
    ).toBe(400);

    const msg = nextEvent(gmS, 'chat:message');
    const sent = await v1(chatSecret, 'POST', `/v1/campaigns/${campaignId}/call/chat.send`, {
      text: 'pela API',
    });
    expect(sent.status).toBe(200);
    expect((await msg).message).toMatchObject({ text: 'pela API', authorId: alice.userId });
  });

  it('eventos por SSE só com o que o dono do token veria', async () => {
    const ctrl = new AbortController();
    const res = await fetch(`${server.baseUrl}/v1/campaigns/${campaignId}/events`, {
      headers: { authorization: `Bearer ${readSecret}` },
      signal: ctrl.signal,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const read = async (until: (b: string) => boolean) => {
      const deadline = Date.now() + 3000;
      while (!until(buffer) && Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value);
      }
    };
    await read((b) => b.includes(': ok'));
    await ok(gmS, 'roll', { expression: '1d20', label: 'Secreta', visibility: 'gm' });
    await ok(aliceS, 'roll', { expression: '1d6', label: 'Cega', visibility: 'blind' });
    await ok(gmS, 'chat:send', { text: 'aberto' });
    await read((b) => b.includes('aberto'));
    ctrl.abort();
    expect(buffer).toContain('event: chat.message');
    expect(buffer).toContain('"text":"aberto"');
    expect(buffer).not.toContain('Secreta');
    // Rolagem cega da própria Alice: ela sabe que rolou, mas não o resultado.
    const blind = buffer.split('\n\n').find((b) => b.includes('Cega'))!;
    expect(blind).toContain('"redacted":true');
    expect(blind).not.toContain('"total"');
    expect(blind).not.toContain('"dice"');
  });

  it('token revogado deixa de valer', async () => {
    const list = await alice.get('/me/tokens');
    const id = list.body.find((t: any) => t.name === 'Leitura').id;
    expect((await gm.del(`/me/tokens/${id}`)).status).toBe(404);
    expect((await alice.del(`/me/tokens/${id}`)).status).toBe(204);
    expect((await v1(readSecret, 'GET', '/v1/me')).status).toBe(401);
  });

  it('limite de 60 chamadas por minuto por token', async () => {
    const secret = (await gm.post('/me/tokens', { name: 'Muitas', scopes: ['read'] })).body.secret;
    const statuses: number[] = [];
    for (let i = 0; i < 62; i++) statuses.push((await v1(secret, 'GET', '/v1/me')).status);
    expect(statuses.filter((s) => s === 200).length).toBeLessThanOrEqual(60);
    expect(statuses.at(-1)).toBe(429);
  });
});
