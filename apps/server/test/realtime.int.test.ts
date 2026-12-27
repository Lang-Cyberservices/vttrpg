import type { Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  nextEvent,
  noEvent,
  registerUser,
  startTestServer,
  type Client,
  type TestServer,
} from './helpers.js';

type U = Client & { userId: number };

describe('tempo real: cenas, tokens, névoa, chat e rolagens', () => {
  let server: TestServer;
  let gm: U, alice: U, bob: U, watcher: U;
  let gmS: Socket, aliceS: Socket, bobS: Socket, watcherS: Socket;
  let campaignId: number;
  let sceneId: number;

  const ack = async <T = any>(s: Socket, event: string, payload: unknown = {}) =>
    (await s.timeout(5000).emitWithAck(event, payload)) as
      { ok: true; data: T } | { ok: false; error: string; message: string; current?: any };
  const ok = async <T = any>(s: Socket, event: string, payload: unknown = {}): Promise<T> => {
    const res = await ack<T>(s, event, payload);
    if (!res.ok) throw new Error(`${event} falhou: ${res.error} ${res.message}`);
    return res.data;
  };

  beforeAll(async () => {
    server = await startTestServer();
    gm = await registerUser(server.baseUrl, 'Mestre');
    alice = await registerUser(server.baseUrl, 'Alice');
    bob = await registerUser(server.baseUrl, 'Bob');
    watcher = await registerUser(server.baseUrl, 'Obs');

    campaignId = (await gm.post('/campaigns', { theater: false, name: 'Mesa' })).body.campaign.id;
    const playerInvite = (await gm.post(`/campaigns/${campaignId}/invites`, {})).body.invite.code;
    const obsInvite = (await gm.post(`/campaigns/${campaignId}/invites`, { role: 'observer' })).body
      .invite.code;
    await alice.post(`/invites/${playerInvite}/accept`);
    await bob.post(`/invites/${playerInvite}/accept`);
    await watcher.post(`/invites/${obsInvite}/accept`);

    [gmS, aliceS, bobS, watcherS] = await Promise.all([
      gm.socket(),
      alice.socket(),
      bob.socket(),
      watcher.socket(),
    ]);
  });

  afterAll(async () => {
    for (const s of [gmS, aliceS, bobS, watcherS]) s?.disconnect();
    await server?.close();
  });

  it('socket sem sessão é recusado', async () => {
    const { io } = await import('socket.io-client');
    const anon = io(server.baseUrl, { transports: ['websocket'], reconnection: false });
    const err = await new Promise<Error>((resolve) => anon.once('connect_error', resolve));
    expect(err.message).toBe('unauthorized');
    anon.disconnect();
  });

  it('não membro não entra na campanha', async () => {
    const stranger = await registerUser(server.baseUrl, 'Estranho');
    const s = await stranger.socket();
    const res = await ack(s, 'campaign:join', { campaignId });
    expect(res).toMatchObject({ ok: false, error: 'not_found' });
    s.disconnect();
  });

  it('todos entram; presença é avisada', async () => {
    const join = await ok(gmS, 'campaign:join', { campaignId });
    expect(join.me).toEqual({ userId: gm.userId, role: 'gm' });
    expect(join.scenes).toEqual([]);

    const presence = nextEvent(gmS, 'member:presence');
    await ok(aliceS, 'campaign:join', { campaignId });
    expect(await presence).toEqual({ userId: alice.userId, online: true });
    await ok(bobS, 'campaign:join', { campaignId });
    const w = await ok(watcherS, 'campaign:join', { campaignId });
    expect(w.me.role).toBe('observer');
    expect(w.members.filter((m: any) => m.online)).toHaveLength(4);
  });

  it('só o mestre cria cena; a primeira vira a ativa', async () => {
    expect(await ack(aliceS, 'scene:create', { name: 'Hack' })).toMatchObject({
      ok: false,
      error: 'forbidden',
    });
    const activated = nextEvent(aliceS, 'scene:activated');
    const scene = await ok(gmS, 'scene:create', { name: 'Taverna', gridSize: 50 });
    sceneId = scene.id;
    expect(scene).toMatchObject({
      name: 'Taverna',
      gridSize: 50,
      width: 2100,
      mapOffsetX: 0,
      mapOffsetY: 0,
      fog: { enabled: false },
    });
    expect(await activated).toEqual({ sceneId });
    const state = await ok(aliceS, 'scene:get', { sceneId });
    expect(state.scene.id).toBe(sceneId);
    expect(state.tokens).toEqual([]);
  });

  it('jogador não vê cena inativa', async () => {
    const other = await ok(gmS, 'scene:create', { name: 'Masmorra' });
    expect(await ack(aliceS, 'scene:get', { sceneId: other.id })).toMatchObject({
      ok: false,
      error: 'not_found',
    });
    expect((await ok(gmS, 'scene:get', { sceneId: other.id })).scene.name).toBe('Masmorra');
  });

  describe('tokens', () => {
    let tokenId: number;
    let version: number;

    it('mestre cria token controlado pela Alice; todos recebem', async () => {
      const seen = Promise.all([
        nextEvent(aliceS, 'token:created'),
        nextEvent(bobS, 'token:created'),
      ]);
      const token = await ok(gmS, 'token:create', {
        sceneId,
        name: 'Alice, a Bárbara',
        x: 100,
        y: 100,
        controlledBy: [alice.userId],
      });
      tokenId = token.id;
      version = token.version;
      const [a, b] = await seen;
      expect(a.token).toMatchObject({ id: tokenId, name: 'Alice, a Bárbara', layer: 'tokens' });
      expect(b.token.id).toBe(tokenId);
    });

    it('Alice move o próprio token e todos veem (RN-076)', async () => {
      const seenByBob = nextEvent(bobS, 'token:updated');
      const moved = await ok(aliceS, 'token:update', {
        id: tokenId,
        version,
        patch: { x: 150, y: 200 },
      });
      expect(moved).toMatchObject({ x: 150, y: 200, version: version + 1 });
      expect((await seenByBob).token).toMatchObject({ x: 150, y: 200 });
      version = moved.version;
    });

    it('Alice não renomeia; Bob e observador não movem', async () => {
      expect(
        await ack(aliceS, 'token:update', { id: tokenId, version, patch: { name: 'X' } }),
      ).toMatchObject({ ok: false, error: 'forbidden' });
      expect(
        await ack(bobS, 'token:update', { id: tokenId, version, patch: { x: 0 } }),
      ).toMatchObject({ ok: false, error: 'forbidden' });
      expect(
        await ack(watcherS, 'token:update', { id: tokenId, version, patch: { x: 0 } }),
      ).toMatchObject({ ok: false, error: 'forbidden' });
    });

    it('versão desatualizada é rejeitada com o estado atual (RNF-005)', async () => {
      const res = await ack(gmS, 'token:update', { id: tokenId, version: 1, patch: { x: 999 } });
      expect(res).toMatchObject({ ok: false, error: 'conflict' });
      expect((res as any).current).toMatchObject({ x: 150, version });
    });

    it('token na camada do mestre some para jogadores e volta ao sair dela', async () => {
      const gone = Promise.all([
        nextEvent(aliceS, 'token:deleted'),
        nextEvent(watcherS, 'token:deleted'),
      ]);
      const gmSees = nextEvent(gmS, 'token:updated');
      const hidden = await ok(gmS, 'token:update', {
        id: tokenId,
        version,
        patch: { layer: 'gm' },
      });
      version = hidden.version;
      expect((await gone)[0]).toEqual({ sceneId, tokenId });
      expect((await gmSees).token.layer).toBe('gm');

      // Não aparece no estado da cena para jogadores; Alice não consegue mover
      expect((await ok(aliceS, 'scene:get', { sceneId })).tokens).toEqual([]);
      expect((await ok(gmS, 'scene:get', { sceneId })).tokens).toHaveLength(1);
      expect(
        await ack(aliceS, 'token:update', { id: tokenId, version, patch: { x: 1 } }),
      ).toMatchObject({ ok: false, error: 'not_found' });

      // Movimentos na camada do mestre não vazam
      const silent = noEvent(aliceS, 'token:updated');
      version = (await ok(gmS, 'token:update', { id: tokenId, version, patch: { x: 300 } }))
        .version;
      await silent;

      const back = nextEvent(aliceS, 'token:created');
      version = (
        await ok(gmS, 'token:update', { id: tokenId, version, patch: { layer: 'tokens' } })
      ).version;
      expect((await back).token).toMatchObject({ id: tokenId, x: 300 });
    });

    it('controlledBy só aceita membros da campanha', async () => {
      const res = await ack(gmS, 'token:create', {
        sceneId,
        name: 'X',
        x: 0,
        y: 0,
        controlledBy: [999999],
      });
      expect(res).toMatchObject({ ok: false, error: 'bad_request' });
    });

    it('mestre remove o token; jogadores são avisados', async () => {
      const gone = nextEvent(bobS, 'token:deleted');
      await ok(gmS, 'token:delete', { tokenId });
      expect(await gone).toEqual({ sceneId, tokenId });
    });
  });

  it('névoa: só o mestre altera; todos recebem as operações', async () => {
    expect(await ack(aliceS, 'fog:set', { sceneId, enabled: true })).toMatchObject({
      ok: false,
      error: 'forbidden',
    });
    const enabled = Promise.all([nextEvent(aliceS, 'fog:updated'), nextEvent(bobS, 'fog:updated')]);
    await ok(gmS, 'fog:set', { sceneId, enabled: true, reset: 'covered' });
    for (const e of await enabled) expect(e.fog).toEqual({ enabled: true, ops: [] });

    const revealed = nextEvent(bobS, 'fog:updated');
    await ok(gmS, 'fog:apply', { sceneId, op: { t: 'reveal', x: 0, y: 0, w: 200, h: 100 } });
    expect((await revealed).fog.ops).toEqual([{ t: 'reveal', x: 0, y: 0, w: 200, h: 100 }]);
  });

  describe('chat e rolagens (RN-050..056)', () => {
    it('rolagem pública: resultado calculado no servidor e entregue a todos', async () => {
      const toBob = nextEvent(bobS, 'chat:message');
      const msg = await ok(aliceS, 'roll', { expression: '2d6+3', label: 'Ataque' });
      expect(msg).toMatchObject({
        kind: 'roll',
        text: 'Ataque',
        visibility: 'public',
        redacted: false,
      });
      expect(msg.roll.total).toBeGreaterThanOrEqual(5);
      expect(msg.roll.total).toBeLessThanOrEqual(15);
      expect(msg.roll.terms[0].dice).toHaveLength(2);
      expect((await toBob).message.roll.total).toBe(msg.roll.total);
    });

    it('expressão inválida volta como erro de validação', async () => {
      expect(await ack(aliceS, 'roll', { expression: '1d20+abc' })).toMatchObject({
        ok: false,
        error: 'bad_request',
      });
    });

    it('rolagem às cegas: mestre vê, autor recebe oculta, outros nada', async () => {
      const gmGets = nextEvent(gmS, 'chat:message');
      const bobSilent = noEvent(bobS, 'chat:message');
      const mine = await ok(aliceS, 'roll', { expression: '1d20', visibility: 'blind' });
      expect(mine).toMatchObject({ redacted: true, roll: null });
      const forGm = (await gmGets).message;
      expect(forGm.redacted).toBe(false);
      expect(forGm.roll.total).toBeGreaterThanOrEqual(1);
      await bobSilent;
    });

    it('sussurro: só autor e destinatário', async () => {
      const bobGets = nextEvent(bobS, 'chat:message');
      const gmSilent = noEvent(gmS, 'chat:message');
      await ok(aliceS, 'chat:send', {
        text: 'psiu',
        visibility: 'whisper',
        recipients: [bob.userId],
      });
      expect((await bobGets).message).toMatchObject({ text: 'psiu', visibility: 'whisper' });
      await gmSilent;
    });

    it('rolagem pública do observador vira privada (não interfere no jogo)', async () => {
      const msg = await ok(watcherS, 'roll', { expression: '1d6' });
      expect(msg.visibility).toBe('gm');
    });

    it('histórico respeita a visibilidade de quem pede', async () => {
      const forBob = await ok(bobS, 'chat:history', {});
      const forGm = await ok(gmS, 'chat:history', {});
      const forAlice = await ok(aliceS, 'chat:history', {});
      // Bob: pública + sussurro. Mestre: pública + cega + privada do observador.
      expect(forBob.map((m: any) => m.visibility)).toEqual(['public', 'whisper']);
      expect(forGm.map((m: any) => m.visibility)).toEqual(['public', 'blind', 'gm']);
      expect(forAlice.find((m: any) => m.visibility === 'blind')).toMatchObject({
        redacted: true,
        roll: null,
      });
    });
  });

  it('ping e régua chegam aos outros na cena ativa', async () => {
    const pinged = nextEvent(bobS, 'ping');
    await ok(aliceS, 'ping', { sceneId, x: 10, y: 20 });
    expect(await pinged).toMatchObject({ sceneId, x: 10, y: 20, userId: alice.userId });

    const ruler = nextEvent(gmS, 'ruler');
    await ok(aliceS, 'ruler', {
      sceneId,
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
    });
    expect((await ruler).points).toHaveLength(2);
  });

  it('mestre rebaixado sai da sala do mestre e deixa de ver tokens ocultos', async () => {
    const coGm = await registerUser(server.baseUrl, 'CoMestre');
    const code = (await gm.post(`/campaigns/${campaignId}/invites`, {})).body.invite.code;
    await coGm.post(`/invites/${code}/accept`);
    await gm.patch(`/campaigns/${campaignId}/members/${coGm.userId}`, { role: 'gm' });
    const s = await coGm.socket();
    try {
      await ok(s, 'campaign:join', { campaignId });
      const hidden = await ok(gmS, 'token:create', {
        sceneId,
        name: 'Espião',
        x: 0,
        y: 0,
        layer: 'gm',
      });

      const updated = nextEvent(s, 'member:updated');
      await gm.patch(`/campaigns/${campaignId}/members/${coGm.userId}`, { role: 'player' });
      const members = (await updated).members;
      expect(members.find((m: any) => m.userId === coGm.userId).role).toBe('player');

      // Movimento na camada do mestre não chega mais
      const silent = noEvent(s, 'token:updated');
      await ok(gmS, 'token:update', { id: hidden.id, version: hidden.version, patch: { x: 70 } });
      await silent;
      await ok(gmS, 'token:delete', { tokenId: hidden.id });
    } finally {
      s.disconnect();
    }
  });

  it('editar a campanha pela API avisa a mesa em tempo real', async () => {
    const c = (await gm.get(`/campaigns/${campaignId}`)).body.campaign;
    const seen = nextEvent(aliceS, 'campaign:updated');
    await gm.patch(`/campaigns/${campaignId}`, { version: c.version, name: 'Mesa Renomeada' });
    expect(await seen).toMatchObject({ name: 'Mesa Renomeada', status: 'active' });
  });

  it('papel é relido a cada evento: jogador removido perde acesso na hora', async () => {
    const removed = nextEvent(bobS, 'member:removed');
    await bob.del(`/campaigns/${campaignId}/members/${bob.userId}`);
    expect(await removed).toEqual({ campaignId });
    expect(await ack(bobS, 'roll', { expression: '1d4' })).toMatchObject({
      ok: false,
      error: 'not_found',
    });
  });

  it('campanha arquivada bloqueia ações de escrita', async () => {
    const version = (await gm.get(`/campaigns/${campaignId}`)).body.campaign.version;
    await gm.patch(`/campaigns/${campaignId}`, { version, status: 'archived' });
    expect(await ack(aliceS, 'roll', { expression: '1d4' })).toMatchObject({
      ok: false,
      error: 'archived',
    });
    // Leitura continua funcionando
    expect((await ack(aliceS, 'chat:history', {})).ok).toBe(true);
  });
});
