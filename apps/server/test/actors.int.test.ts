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

/**
 * Critério do M2: um jogador cria um personagem, abre a ficha, move o token e
 * vê os dados atualizados sem duplicação. Mais posse, visibilidade por campo,
 * tokens não vinculados, histórico e duplicação.
 */
describe('atores e fichas', () => {
  let server: TestServer;
  let gm: U, alice: U, bob: U;
  let gmS: Socket, aliceS: Socket, bobS: Socket;
  let campaignId: number;
  let sceneId: number;
  let heroId: number;
  let heroTokenId: number;
  let goblinId: number;
  let systemVersion: number;

  const ack = async <T = any>(s: Socket, event: string, payload: unknown = {}) =>
    (await s.timeout(5000).emitWithAck(event, payload)) as
      { ok: true; data: T } | { ok: false; error: string; message: string; current?: any };
  const ok = async <T = any>(s: Socket, event: string, payload: unknown = {}): Promise<T> => {
    const res = await ack<T>(s, event, payload);
    if (!res.ok) throw new Error(`${event} falhou: ${res.error} ${res.message}`);
    return res.data;
  };

  const config = {
    fields: [
      { key: 'for', label: 'Força', type: 'number', default: 10, visibility: 'observer' },
      { key: 'mod', label: 'Mod. Força', type: 'number', formula: 'floor((for - 10) / 2)' },
      { key: 'nivel', label: 'Nível', type: 'number', default: 1, visibility: 'limited' },
      {
        key: 'pv',
        label: 'PV',
        type: 'resource',
        default: 10,
        maxFormula: '10 + nivel * 2',
        visibility: 'limited',
      },
      { key: 'segredo', label: 'Segredo', type: 'text', visibility: 'gm' },
    ],
  };

  beforeAll(async () => {
    server = await startTestServer();
    gm = await registerUser(server.baseUrl, 'Mestre');
    alice = await registerUser(server.baseUrl, 'Alice');
    bob = await registerUser(server.baseUrl, 'Bob');
    campaignId = (await gm.post('/campaigns', { theater: false, name: 'Fichas' })).body.campaign.id;
    const code = (await gm.post(`/campaigns/${campaignId}/invites`, {})).body.invite.code;
    await alice.post(`/invites/${code}/accept`);
    await bob.post(`/invites/${code}/accept`);
    [gmS, aliceS, bobS] = await Promise.all([gm.socket(), alice.socket(), bob.socket()]);
    for (const s of [gmS, aliceS, bobS]) await ok(s, 'campaign:join', { campaignId });
    sceneId = (await ok(gmS, 'scene:create', { name: 'Estrada' })).id;
  });

  afterAll(async () => {
    for (const s of [gmS, aliceS, bobS]) s?.disconnect();
    await server?.close();
  });

  it('campanha nova vem com a ficha padrão', async () => {
    const join = await ok(aliceS, 'campaign:join', { campaignId });
    expect(join.system.systemId).toBe('simple');
    expect(join.system.customFields.map((f: any) => f.key)).toContain('pv');
    expect(join.actors).toEqual([]);
    systemVersion = join.system.version;
  });

  it('só o mestre edita o schema; fórmula inválida é recusada', async () => {
    expect(await ack(aliceS, 'system:update', { version: systemVersion, config })).toMatchObject({
      ok: false,
      error: 'forbidden',
    });
    const bad = await ack(gmS, 'system:update', {
      version: systemVersion,
      config: { fields: [{ key: 'a', label: 'A', type: 'number', formula: 'b + 1' }] },
    });
    expect(bad).toMatchObject({ ok: false, error: 'bad_request' });

    const aliceGot = nextEvent(aliceS, 'system:updated');
    const saved = await ok(gmS, 'system:update', { version: systemVersion, config });
    systemVersion = saved.version;
    expect(saved.customFields).toHaveLength(5);
    // Jogadores não recebem a definição de campos só do mestre.
    const forAlice = (await aliceGot).system;
    expect(forAlice.customFields.map((f: any) => f.key)).not.toContain('segredo');

    expect(await ack(gmS, 'system:update', { version: 1, config })).toMatchObject({
      ok: false,
      error: 'conflict',
    });
  });

  it('jogador cria o personagem: é dono; o grupo vê só o nome e campos limitados', async () => {
    const bobSees = nextEvent(bobS, 'actor:upserted');
    const gmSees = nextEvent(gmS, 'actor:upserted');
    const hero = await ok(aliceS, 'actor:create', { name: 'Aria', type: 'pc' });
    heroId = hero.id;
    expect(hero.myLevel).toBe('owner');
    expect(hero.values).toMatchObject({ for: 10, mod: 0, nivel: 1, 'pv.value': 10, 'pv.max': 12 });
    expect(hero.values.segredo).toBeUndefined();
    expect(hero.ownership).toBeNull();

    const forBob = (await bobSees).actor;
    expect(forBob.myLevel).toBe('limited');
    expect(Object.keys(forBob.values).sort()).toEqual(['nivel', 'pv.max', 'pv.value']);

    const forGm = (await gmSees).actor;
    expect(forGm.ownership).toEqual({ [alice.userId]: 'owner' });
    expect(forGm.values.segredo).toBe('');
  });

  it('dono edita a ficha; derivados recalculam; quem não é dono não edita', async () => {
    const bobSees = nextEvent(bobS, 'actor:upserted');
    const res = await ok(aliceS, 'sheet:update', {
      actorId: heroId,
      changes: { for: 16, nivel: 3 },
    });
    expect(res.actor.values).toMatchObject({ for: 16, mod: 3, nivel: 3, 'pv.max': 16 });
    expect((await bobSees).actor.values).toEqual({ nivel: 3, 'pv.value': 10, 'pv.max': 16 });

    expect(await ack(bobS, 'sheet:update', { actorId: heroId, changes: { for: 1 } })).toMatchObject(
      {
        ok: false,
        error: 'forbidden',
      },
    );
    expect(
      await ack(aliceS, 'sheet:update', { actorId: heroId, changes: { mod: 9 } }),
    ).toMatchObject({
      ok: false,
      error: 'bad_request',
    });
    expect(
      await ack(aliceS, 'sheet:update', { actorId: heroId, changes: { segredo: 'x' } }),
    ).toMatchObject({ ok: false, error: 'forbidden' });
  });

  it('dono coloca o token na cena ativa; move; o token mostra os dados do ator', async () => {
    const gmSees = nextEvent(gmS, 'token:created');
    const token = await ok(aliceS, 'token:create', { sceneId, actorId: heroId, x: 100, y: 100 });
    heroTokenId = token.id;
    expect(token).toMatchObject({
      name: 'Aria',
      actorId: heroId,
      actorLink: true,
      bar1: 'pv',
      layer: 'tokens',
      controlledBy: [],
      sheet: null,
    });
    expect((await gmSees).token.id).toBe(token.id);

    const moved = await ok(aliceS, 'token:update', {
      id: token.id,
      version: token.version,
      patch: { x: 300, y: 200 },
    });
    expect(moved.x).toBe(300);
    expect(
      await ack(aliceS, 'token:update', {
        id: token.id,
        version: moved.version,
        patch: { layer: 'gm' },
      }),
    ).toMatchObject({ ok: false, error: 'forbidden' });

    // Editar pelo token vinculado altera o próprio ator (sem duplicar dados).
    const res = await ok(aliceS, 'sheet:update', { tokenId: token.id, changes: { 'pv.value': 4 } });
    expect(res.actor.id).toBe(heroId);
    expect(res.actor.values['pv.value']).toBe(4);
    const join = await ok(aliceS, 'campaign:join', { campaignId });
    expect(join.actors).toHaveLength(1);
    expect(join.actors[0].values['pv.value']).toBe(4);
  });

  it('jogador não coloca token de ator alheio', async () => {
    expect(await ack(bobS, 'token:create', { sceneId, actorId: heroId, x: 0, y: 0 })).toMatchObject(
      { ok: false, error: 'forbidden' },
    );
    expect(await ack(bobS, 'token:create', { sceneId, name: 'Solto', x: 0, y: 0 })).toMatchObject({
      ok: false,
      error: 'forbidden',
    });
  });

  it('NPC do mestre fica oculto; tokens não vinculados têm valores próprios', async () => {
    const quiet = noEvent(aliceS, 'actor:upserted');
    const goblin = await ok(gmS, 'actor:create', { name: 'Goblin', type: 'npc' });
    goblinId = goblin.id;
    await quiet;
    expect(goblin.defaultOwnership).toBe('none');

    const t1 = await ok(gmS, 'token:create', { sceneId, actorId: goblinId, x: 0, y: 0 });
    const t2 = await ok(gmS, 'token:create', { sceneId, actorId: goblinId, x: 50, y: 0 });
    expect(t1.actorLink).toBe(false);
    expect(t1.sheet.values['pv.value']).toBe(10);

    const aliceSees = nextEvent(aliceS, 'token:updated');
    await ok(gmS, 'sheet:update', { tokenId: t1.id, changes: { 'pv.value': 3 } });
    const seen = (await aliceSees).token;
    expect(seen.id).toBe(t1.id);
    // Sem posse do goblin, Alice não vê a ficha nem a barra.
    expect(seen.sheet).toEqual({ values: {}, errors: {} });

    const state = await ok(gmS, 'scene:get', { sceneId });
    const g1 = state.tokens.find((t: any) => t.id === t1.id);
    const g2 = state.tokens.find((t: any) => t.id === t2.id);
    expect(g1.sheet.values['pv.value']).toBe(3);
    expect(g2.sheet.values['pv.value']).toBe(10);

    // Alterar o ator base muda os tokens não vinculados onde não há valor próprio.
    const both = [nextEvent(gmS, 'token:updated'), nextEvent(gmS, 'token:updated')];
    await ok(gmS, 'sheet:update', { actorId: goblinId, changes: { nivel: 5 } });
    const updates = await Promise.all(both);
    for (const u of updates) expect(u.token.sheet.values['pv.max']).toBe(20);

    // null volta a usar o valor do ator.
    const back = await ok(gmS, 'sheet:update', { tokenId: t1.id, changes: { 'pv.value': null } });
    expect(back.token.sheet.values['pv.value']).toBe(10);
  });

  it('mestre concede posse: o jogador passa a ver a ficha e a barra; e perde ao retirar', async () => {
    const goblin = (await ok(gmS, 'actor:list')).find((a: any) => a.id === goblinId);
    const aliceSees = nextEvent(aliceS, 'actor:upserted');
    const updated = await ok(gmS, 'actor:update', {
      id: goblinId,
      version: goblin.version,
      patch: { ownership: { [alice.userId]: 'observer' } },
    });
    const forAlice = (await aliceSees).actor;
    expect(forAlice.myLevel).toBe('observer');
    expect(forAlice.values.for).toBe(10);
    expect(forAlice.values.segredo).toBeUndefined();

    expect(
      await ack(gmS, 'actor:update', {
        id: goblinId,
        version: goblin.version,
        patch: { name: 'Velho' },
      }),
    ).toMatchObject({ ok: false, error: 'conflict' });

    const removed = nextEvent(aliceS, 'actor:removed');
    await ok(gmS, 'actor:update', {
      id: goblinId,
      version: updated.version,
      patch: { ownership: {} },
    });
    expect(await removed).toEqual({ actorId: goblinId });
    expect(await ack(aliceS, 'actor:history', { actorId: goblinId })).toMatchObject({
      ok: false,
      error: 'not_found',
    });
  });

  it('dono renomeia; não muda tipo nem posse', async () => {
    const hero = (await ok(aliceS, 'actor:list')).find((a: any) => a.id === heroId);
    const renamed = await ok(aliceS, 'actor:update', {
      id: heroId,
      version: hero.version,
      patch: { name: 'Aria, a Brava' },
    });
    expect(renamed.name).toBe('Aria, a Brava');
    expect(
      await ack(aliceS, 'actor:update', {
        id: heroId,
        version: renamed.version,
        patch: { defaultOwnership: 'owner' },
      }),
    ).toMatchObject({ ok: false, error: 'forbidden' });
  });

  it('histórico registra quem mudou o quê, escondendo campos invisíveis', async () => {
    await ok(gmS, 'sheet:update', {
      actorId: heroId,
      changes: { segredo: 'amaldiçoada', for: 18 },
    });
    const forGm = await ok(gmS, 'actor:history', { actorId: heroId });
    expect(forGm[0].changes).toEqual(
      expect.arrayContaining([
        { path: 'segredo', from: '', to: 'amaldiçoada' },
        { path: 'for', from: 16, to: 18 },
      ]),
    );
    expect(forGm.some((e: any) => e.changes.some((c: any) => c.path === '@name'))).toBe(true);

    const forAlice = await ok(aliceS, 'actor:history', { actorId: heroId });
    const paths = forAlice.flatMap((e: any) => e.changes.map((c: any) => c.path));
    expect(paths).toContain('for');
    expect(paths).not.toContain('segredo');

    const forBob = await ok(bobS, 'actor:history', { actorId: heroId });
    const bobPaths = forBob.flatMap((e: any) => e.changes.map((c: any) => c.path));
    expect(bobPaths).not.toContain('for');
    expect(bobPaths).toContain('nivel');
  });

  it('duplicação copia só o que foi escolhido', async () => {
    const copy = await ok(gmS, 'actor:duplicate', {
      id: heroId,
      name: 'Aria 2',
      include: { values: false, image: true, ownership: true },
    });
    expect(copy.name).toBe('Aria 2');
    expect(copy.values.for).toBe(10);
    expect(copy.ownership).toEqual({ [alice.userId]: 'owner' });

    const full = await ok(gmS, 'actor:duplicate', { id: heroId });
    expect(full.values.for).toBe(18);
    expect(full.ownership).toEqual({});
    expect(await ack(aliceS, 'actor:duplicate', { id: heroId })).toMatchObject({
      ok: false,
      error: 'forbidden',
    });
  });

  it('apagar o ator mantém o token na cena, sem vínculo (RN-037)', async () => {
    const tokenUpdate = nextEvent(aliceS, 'token:updated');
    const removed = nextEvent(bobS, 'actor:removed');
    await ok(aliceS, 'actor:delete', { actorId: heroId });
    expect(await removed).toEqual({ actorId: heroId });
    const t = (await tokenUpdate).token;
    expect(t.id).toBe(heroTokenId);
    expect(t.actorId).toBeNull();
    const state = await ok(gmS, 'scene:get', { sceneId });
    expect(state.tokens.some((x: any) => x.id === heroTokenId)).toBe(true);
  });
});
