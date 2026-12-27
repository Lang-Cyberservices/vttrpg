import type { Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ack,
  imageForm,
  nextEvent,
  ok,
  registerUser,
  startTestServer,
  type Client,
  type TestServer,
} from './helpers.js';

type U = Client & { userId: number };

describe('modo teatro: mesa inicial, lugares, handouts e destaque', () => {
  let server: TestServer;
  let gm: U, alice: U, bob: U;
  let gmS: Socket, aliceS: Socket, bobS: Socket;
  let campaignId: number;
  let tableId: number;
  let imageId: number;

  beforeAll(async () => {
    server = await startTestServer();
    gm = await registerUser(server.baseUrl, 'Mestre');
    alice = await registerUser(server.baseUrl, 'Alice');
    bob = await registerUser(server.baseUrl, 'Bob');
    campaignId = (await gm.post('/campaigns', { name: 'Teatro' })).body.campaign.id;
    const invite = (await gm.post(`/campaigns/${campaignId}/invites`, {})).body.invite.code;
    await alice.post(`/invites/${invite}/accept`);
    await bob.post(`/invites/${invite}/accept`);
    imageId = (await gm.request('POST', `/campaigns/${campaignId}/assets`, imageForm())).body.asset
      .id;
    [gmS, aliceS, bobS] = await Promise.all([gm.socket(), alice.socket(), bob.socket()]);
    for (const s of [gmS, aliceS, bobS]) await ok(s, 'campaign:join', { campaignId });
  });

  afterAll(async () => {
    for (const s of [gmS, aliceS, bobS]) s?.disconnect();
    await server?.close();
  });

  it('campanha nova já abre na mesa: sem grade, fundo de madeira', async () => {
    const join = await ok(aliceS, 'campaign:join', { campaignId });
    expect(join.scenes).toEqual([
      { id: expect.any(Number), name: 'Mesa', sort: 0, kind: 'theater' },
    ]);
    tableId = join.scenes[0].id;
    expect(join.campaign.activeSceneId).toBe(tableId);
    const state = await ok(aliceS, 'scene:get', { sceneId: tableId });
    expect(state.scene).toMatchObject({
      kind: 'theater',
      gridType: 'none',
      width: 1920,
      height: 1080,
      background: 'wood',
      mood: 'none',
      spotlight: null,
    });
    expect(state.scene.floors).toHaveLength(1);
  });

  it('sem a opção, a campanha começa vazia', async () => {
    const id = (await gm.post('/campaigns', { name: 'Vazia', theater: false })).body.campaign.id;
    const s = await gm.socket();
    try {
      const join = await ok(s, 'campaign:join', { campaignId: id });
      expect(join.scenes).toEqual([]);
      expect(join.campaign.activeSceneId).toBeNull();
    } finally {
      s.disconnect();
    }
  });

  it('a mesa não liga névoa nem visão dinâmica', async () => {
    expect(await ack(gmS, 'fog:set', { sceneId: tableId, enabled: true })).toMatchObject({
      ok: false,
      error: 'bad_request',
    });
    const { scene } = await ok(gmS, 'scene:get', { sceneId: tableId });
    expect(
      await ack(gmS, 'scene:update', {
        id: tableId,
        version: scene.version,
        patch: { vision: { ...scene.vision, enabled: true } },
      }),
    ).toMatchObject({ ok: false, error: 'bad_request' });
  });

  it('mestre cria outra mesa e um mapa; a mesa ignora o tamanho pedido', async () => {
    const other = await ok(gmS, 'scene:create', {
      name: 'Taverna',
      kind: 'theater',
      width: 500,
      height: 500,
    });
    expect(other).toMatchObject({ kind: 'theater', width: 1920, gridType: 'none' });
    const map = await ok(gmS, 'scene:create', { name: 'Masmorra', gridSize: 50 });
    expect(map).toMatchObject({ kind: 'map', gridType: 'square', background: null });
  });

  it('fundo e clima mudam para todos na cena', async () => {
    const { scene } = await ok(gmS, 'scene:get', { sceneId: tableId });
    const seen = nextEvent(aliceS, 'scene:updated');
    await ok(gmS, 'scene:update', {
      id: tableId,
      version: scene.version,
      patch: { background: 'felt', mood: 'candle' },
    });
    expect((await seen).scene).toMatchObject({ background: 'felt', mood: 'candle' });
  });

  it('jogador senta à mesa com o primeiro personagem que possui', async () => {
    const seated = nextEvent(bobS, 'member:updated');
    const aria = await ok(aliceS, 'actor:create', { name: 'Aria', type: 'pc' });
    const { members } = await seated;
    const me = members.find((m: any) => m.userId === alice.userId);
    expect(me.seat).toEqual({ actorId: aria.id, name: 'Aria', imageUrl: null });
    expect(members.find((m: any) => m.role === 'gm').seat).toBeNull();
  });

  it('jogador troca de personagem; não senta com o de outro; mestre escolhe por ele', async () => {
    const second = await ok(aliceS, 'actor:create', { name: 'Brisa', type: 'pc' });
    const changed = nextEvent(gmS, 'member:updated');
    await ok(aliceS, 'member:seat', { actorId: second.id });
    const { members } = await changed;
    expect(members.find((m: any) => m.userId === alice.userId).seat.name).toBe('Brisa');

    expect(await ack(bobS, 'member:seat', { actorId: second.id })).toMatchObject({
      ok: false,
      error: 'forbidden',
    });
    expect(await ack(bobS, 'member:seat', { userId: alice.userId, actorId: null })).toMatchObject({
      ok: false,
      error: 'forbidden',
    });

    const npc = await ok(gmS, 'actor:create', { name: 'Escudeiro', type: 'npc' });
    const byGm = nextEvent(bobS, 'member:updated');
    await ok(gmS, 'member:seat', { userId: bob.userId, actorId: npc.id });
    expect((await byGm).members.find((m: any) => m.userId === bob.userId).seat.name).toBe(
      'Escudeiro',
    );

    // Renomear o personagem atualiza o lugar à mesa.
    const renamed = nextEvent(aliceS, 'member:updated');
    await ok(gmS, 'actor:update', { id: npc.id, version: npc.version, patch: { name: 'Pajem' } });
    expect((await renamed).members.find((m: any) => m.userId === bob.userId).seat.name).toBe(
      'Pajem',
    );
  });

  it('mestre solta um handout na mesa; jogador não cria handout', async () => {
    const created = nextEvent(aliceS, 'token:created');
    const handout = await ok(gmS, 'token:create', {
      sceneId: tableId,
      kind: 'handout',
      name: 'Carta do rei',
      imageAssetId: imageId,
      x: 300,
      y: 200,
      width: 2.4,
      height: 1.6,
    });
    expect(handout).toMatchObject({ kind: 'handout', name: 'Carta do rei' });
    expect((await created).token.kind).toBe('handout');

    const aria = (await ok(aliceS, 'actor:list')).find((a: any) => a.name === 'Aria');
    const mine = await ok(aliceS, 'token:create', {
      sceneId: tableId,
      actorId: aria.id,
      kind: 'handout',
      x: 10.5,
      y: 20.25,
    });
    expect(mine.kind).toBe('token');
  });

  it('"Mostrar a todos" chega a quem está na cena e fecha para todos', async () => {
    const { scene } = await ok(gmS, 'scene:get', { sceneId: tableId });
    const shown = nextEvent(bobS, 'scene:updated');
    await ok(gmS, 'scene:update', {
      id: tableId,
      version: scene.version,
      patch: { spotlight: { imageAssetId: imageId, title: 'Carta do rei' } },
    });
    const spot = (await shown).scene.spotlight;
    expect(spot).toEqual({
      imageAssetId: imageId,
      title: 'Carta do rei',
      imageUrl: `/api/assets/${imageId}`,
    });

    const closed = nextEvent(bobS, 'scene:updated');
    const now = await ok(gmS, 'scene:get', { sceneId: tableId });
    await ok(gmS, 'scene:update', {
      id: tableId,
      version: now.scene.version,
      patch: { spotlight: null },
    });
    expect((await closed).scene.spotlight).toBeNull();

    // Só imagens da própria campanha.
    const other = (await alice.post('/campaigns', { name: 'Outra' })).body.campaign.id;
    const foreign = (await alice.request('POST', `/campaigns/${other}/assets`, imageForm())).body
      .asset.id;
    const latest = await ok(gmS, 'scene:get', { sceneId: tableId });
    expect(
      await ack(gmS, 'scene:update', {
        id: tableId,
        version: latest.scene.version,
        patch: { spotlight: { imageAssetId: foreign, title: '' } },
      }),
    ).toMatchObject({ ok: false, error: 'bad_request' });
  });

  it('exportar e importar mantém a mesa, o clima e os handouts', async () => {
    const exp = await gm.raw('GET', `/campaigns/${campaignId}/export`);
    expect(exp.status).toBe(200);
    const form = new FormData();
    form.append('name', 'Teatro (cópia)');
    form.append('file', new Blob([await exp.arrayBuffer()], { type: 'application/zip' }), 'c.zip');
    const res = await gm.request('POST', '/campaigns/import', form);
    expect(res.status).toBe(201);

    const s = await gm.socket();
    try {
      const join = await ok(s, 'campaign:join', { campaignId: res.body.campaignId });
      const copy = join.scenes.find((x: any) => x.name === 'Mesa');
      expect(copy.kind).toBe('theater');
      const state = await ok(s, 'scene:get', { sceneId: copy.id });
      expect(state.scene).toMatchObject({ background: 'felt', mood: 'candle', gridType: 'none' });
      expect(state.tokens.map((t: any) => t.kind).sort()).toEqual(['handout', 'token']);
    } finally {
      s.disconnect();
    }
  });
});
