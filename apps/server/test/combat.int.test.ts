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
 * Critério do M5: uma sessão de combate completa com as regras do sistema
 * (srd5): iniciativa, turnos, condições com duração, dano e permissões.
 */
describe('combate', () => {
  let server: TestServer;
  let gm: U, alice: U, bob: U;
  let gmS: Socket, aliceS: Socket, bobS: Socket;
  let campaignId: number, sceneId: number;
  let lyraId: number, goblinActorId: number;
  let lyraTok: number, bramTok: number, goblinTok: number, hiddenTok: number;
  let combatId: number;
  const cid: Record<string, number> = {};

  const ack = async <T = any>(s: Socket, event: string, payload: unknown = {}) =>
    (await s.timeout(5000).emitWithAck(event, payload)) as
      { ok: true; data: T } | { ok: false; error: string; message: string };
  const ok = async <T = any>(s: Socket, event: string, payload: unknown = {}): Promise<T> => {
    const res = await ack<T>(s, event, payload);
    if (!res.ok) throw new Error(`${event} falhou: ${res.error} ${res.message}`);
    return res.data;
  };
  const turn = (s: Socket, c: any, direction: 'next' | 'prev' = 'next') =>
    ack(s, 'combat:turn', {
      combatId,
      direction,
      expectedRound: c.round,
      expectedActiveId: c.activeCombatantId,
    });
  const state = () => ok(gmS, 'combat:get', { sceneId });
  const goblinEffects = async () => {
    const t = (await ok(gmS, 'token:fetch', { sceneId, ids: [goblinTok] }))[0];
    return t.effects as any[];
  };

  beforeAll(async () => {
    server = await startTestServer();
    gm = await registerUser(server.baseUrl, 'Mestre');
    alice = await registerUser(server.baseUrl, 'Alice');
    bob = await registerUser(server.baseUrl, 'Bob');
    campaignId = (
      await gm.post('/campaigns', { theater: false, name: 'Combate', systemId: 'srd5' })
    ).body.campaign.id;
    for (const u of [alice, bob]) {
      const code = (await gm.post(`/campaigns/${campaignId}/invites`, {})).body.invite.code;
      await u.post(`/invites/${code}/accept`);
    }
    [gmS, aliceS, bobS] = await Promise.all([gm.socket(), alice.socket(), bob.socket()]);
    for (const s of [gmS, aliceS, bobS]) await ok(s, 'campaign:join', { campaignId });

    sceneId = (await ok(gmS, 'scene:create', { name: 'Arena' })).id;
    const lyra = await ok(aliceS, 'actor:create', { name: 'Lyra' });
    lyraId = lyra.id;
    const bram = await ok(bobS, 'actor:create', { name: 'Bram' });
    const goblin = await ok(gmS, 'actor:create', { name: 'Goblin', type: 'npc' });
    goblinActorId = goblin.id;
    await ok(gmS, 'sheet:update', {
      actorId: goblin.id,
      changes: { 'pv_npc.value': 7, 'pv_npc.max': 7 },
    });
    lyraTok = (await ok(aliceS, 'token:create', { sceneId, actorId: lyra.id, x: 0, y: 0 })).id;
    bramTok = (await ok(bobS, 'token:create', { sceneId, actorId: bram.id, x: 50, y: 0 })).id;
    goblinTok = (await ok(gmS, 'token:create', { sceneId, actorId: goblin.id, x: 100, y: 0 })).id;
    hiddenTok = (
      await ok(gmS, 'token:create', { sceneId, actorId: goblin.id, x: 150, y: 0, layer: 'gm' })
    ).id;
  });

  afterAll(async () => {
    for (const s of [gmS, aliceS, bobS]) s?.disconnect();
    await server?.close();
  });

  it('o mestre monta o combate; quem está na camada do mestre fica oculto', async () => {
    expect(await ack(aliceS, 'combat:add', { sceneId, tokenIds: [lyraTok] })).toMatchObject({
      ok: false,
      error: 'forbidden',
    });
    const seen = nextEvent(aliceS, 'combat:updated');
    const c = await ok(gmS, 'combat:add', {
      sceneId,
      tokenIds: [lyraTok, bramTok, goblinTok, hiddenTok],
    });
    combatId = c.id;
    expect(c.combatants).toHaveLength(4);
    for (const x of c.combatants) cid[x.tokenId] = x.id;
    expect(c.combatants.find((x: any) => x.tokenId === hiddenTok).hidden).toBe(true);

    const forAlice = (await seen).combat;
    expect(forAlice.combatants.map((x: any) => x.tokenId).sort()).toEqual(
      [lyraTok, bramTok, goblinTok].sort(),
    );
    expect(forAlice.combatants.find((x: any) => x.tokenId === lyraTok).canAct).toBe(true);
    expect(forAlice.combatants.find((x: any) => x.tokenId === bramTok).canAct).toBe(false);
    // Adicionar de novo não duplica.
    const again = await ok(gmS, 'combat:add', { sceneId, tokenIds: [lyraTok] });
    expect(again.combatants).toHaveLength(4);
  });

  it('iniciativa pela regra do sistema; jogador só rola a própria', async () => {
    expect(await ack(aliceS, 'combat:rollInitiative', { combatId, which: 'all' })).toMatchObject({
      ok: false,
      error: 'forbidden',
    });
    const msg = nextEvent(aliceS, 'chat:message');
    const c = await ok(aliceS, 'combat:rollInitiative', { combatId, which: 'mine' });
    const roll = (await msg).message;
    expect(roll.kind).toBe('roll');
    expect(roll.roll.expression).toMatch(/^1d20/);
    const mine = c.combatants.find((x: any) => x.tokenId === lyraTok);
    expect(mine.initiative).toBe(roll.roll.total);
    expect(c.combatants.find((x: any) => x.tokenId === bramTok).initiative).toBeNull();

    // A rolagem do oculto não chega aos jogadores.
    const quiet = noEvent(aliceS, 'chat:message', 400);
    await ok(gmS, 'combat:rollInitiative', {
      combatId,
      which: 'ids',
      combatantIds: [cid[hiddenTok]],
    });
    await quiet;

    // Ordem fixa para o resto do teste.
    const set = (tok: number, initiative: number) =>
      ok(gmS, 'combatant:update', { combatantId: cid[tok], patch: { initiative } });
    await set(lyraTok, 20);
    await set(bramTok, 15);
    await set(goblinTok, 10);
    const final = await set(hiddenTok, 5);
    expect(final.combatants.map((x: any) => x.tokenId)).toEqual([
      lyraTok,
      bramTok,
      goblinTok,
      hiddenTok,
    ]);
  });

  it('começa na maior iniciativa; jogador só passa a própria vez; clique duplo conflita', async () => {
    let c = await ok(gmS, 'combat:start', { combatId });
    expect(c).toMatchObject({ started: true, round: 1, activeCombatantId: cid[lyraTok] });

    // Envenenado por 2 rodadas, aplicado na vez da Lyra: conta no início da vez dela.
    expect(
      await ack(aliceS, 'effect:add', {
        tokenId: goblinTok,
        conditionId: 'envenenado',
        unit: 'rounds',
        amount: 2,
      }),
    ).toMatchObject({ ok: false });
    const eff = await ok(gmS, 'effect:add', {
      tokenId: goblinTok,
      conditionId: 'envenenado',
      unit: 'rounds',
      amount: 2,
    });
    expect(eff).toMatchObject({ name: 'Envenenado', icon: '🤢', remaining: 2, combatId });
    expect(await goblinEffects()).toEqual([expect.objectContaining({ name: 'Envenenado' })]);

    expect(await turn(bobS, c)).toMatchObject({ ok: false, error: 'forbidden' });
    const r = await turn(aliceS, c);
    expect(r.ok).toBe(true);
    // Mesmo pedido de novo: o turno já mudou.
    expect(await turn(aliceS, c)).toMatchObject({ ok: false, error: 'conflict' });
    c = (r as any).data;
    expect(c.activeCombatantId).toBe(cid[bramTok]);
    // Jogador não volta o turno.
    expect(await turn(bobS, c, 'prev')).toMatchObject({ ok: false, error: 'forbidden' });
  });

  it('rodadas contam uma vez só, mesmo voltando e avançando', async () => {
    let c = await state();
    const next = async () => (c = ((await turn(gmS, c)) as any).data);
    await next(); // goblin
    await next(); // oculto
    await next(); // Lyra, rodada 2
    expect(c).toMatchObject({ round: 2, activeCombatantId: cid[lyraTok] });
    expect((await goblinEffects())[0].remaining).toBe(1);

    c = ((await turn(gmS, c, 'prev')) as any).data;
    expect(c).toMatchObject({ round: 1, activeCombatantId: cid[hiddenTok] });
    await next();
    expect(c.round).toBe(2);
    expect((await goblinEffects())[0].remaining).toBe(1);

    for (let i = 0; i < 4; i++) await next();
    expect(c).toMatchObject({ round: 3, activeCombatantId: cid[lyraTok] });
    expect(await goblinEffects()).toEqual([]);
  });

  it('turnos contam no fim da vez de quem carrega, fora a vez em que foi aplicado', async () => {
    let c = await state();
    // Vez da Lyra: efeito de 1 turno no Bram acaba no fim da próxima vez dele.
    const bramActor = (await ok(gmS, 'token:fetch', { sceneId, ids: [bramTok] }))[0].actorId;
    await ok(gmS, 'effect:add', {
      actorId: bramActor,
      name: 'Inspirado',
      unit: 'turns',
      amount: 1,
    });
    c = ((await turn(gmS, c)) as any).data; // Bram
    // Aplicado na própria vez do Bram: este turno não conta.
    await ok(gmS, 'effect:add', { actorId: bramActor, name: 'Focado', unit: 'turns', amount: 1 });
    const upd = nextEvent(gmS, 'actor:upserted');
    await turn(gmS, c); // goblin: fim da vez do Bram
    const bram = (await upd).actor;
    expect(bram.effects.map((e: any) => e.name)).toEqual(['Focado']);
  });

  it('dano e cura pelas regras do sistema: mestre em qualquer token, jogador só no seu', async () => {
    expect(
      await ack(aliceS, 'damage:apply', { tokenIds: [goblinTok], amount: 3, kind: 'damage' }),
    ).toMatchObject({ ok: false });
    // Bob vê o token da Lyra mas não é dono dela.
    expect(
      await ack(bobS, 'damage:apply', { tokenIds: [lyraTok], amount: 3, kind: 'damage' }),
    ).toMatchObject({ ok: false, error: 'forbidden' });

    await ok(aliceS, 'sheet:update', {
      actorId: lyraId,
      changes: { 'pv.value': 10, 'pv.max': 10, pv_temp: 3 },
    });
    const msg = nextEvent(aliceS, 'chat:message');
    const upd = nextEvent(aliceS, 'actor:upserted');
    await ok(aliceS, 'damage:apply', { tokenIds: [lyraTok], amount: 5, kind: 'damage' });
    // PV temporários absorvem primeiro.
    expect((await upd).actor.values).toMatchObject({ 'pv.value': 8, pv_temp: 0 });
    expect((await msg).message.text).toBe('Lyra sofreu 5 de dano');

    await ok(aliceS, 'damage:apply', { tokenIds: [lyraTok], amount: 50, kind: 'healing' });
    const lyra = (await ok(aliceS, 'actor:list')).find((a: any) => a.id === lyraId);
    expect(lyra.values['pv.value']).toBe(10);

    // Metade, arredondada para baixo, no PV do NPC (token não vinculado).
    const t = await ok(gmS, 'damage:apply', {
      tokenIds: [goblinTok],
      amount: 5,
      kind: 'damage',
      half: true,
    });
    expect(t.results).toEqual([{ tokenId: goblinTok, amount: 2, ok: true }]);
    const goblin = (await ok(gmS, 'token:fetch', { sceneId, ids: [goblinTok] }))[0];
    expect(goblin.sheet.values['pv_npc.value']).toBe(5);
  });

  it('efeito em segundos acaba sozinho', async () => {
    await ok(gmS, 'effect:add', {
      actorId: goblinActorId,
      name: 'Bênção',
      unit: 'seconds',
      amount: 1,
    });
    const deadline = Date.now() + 5000;
    let effects: any[] = [{}];
    while (Date.now() < deadline) {
      const upd = await nextEvent(gmS, 'actor:upserted', 5000);
      if (upd.actor.id !== goblinActorId) continue;
      effects = upd.actor.effects;
      if (effects.length === 0) break;
    }
    expect(effects).toEqual([]);
  });

  it('apagar o token da vez passa o turno; encerrar remove os efeitos do combate', async () => {
    let c = await state();
    expect(c.activeCombatantId).toBe(cid[goblinTok]);
    await ok(gmS, 'effect:add', { tokenId: goblinTok, conditionId: 'caido', unit: 'unlimited' });
    await ok(gmS, 'effect:add', {
      actorId: lyraId,
      conditionId: 'cego',
      unit: 'rounds',
      amount: 5,
    });
    const upd = nextEvent(aliceS, 'combat:updated');
    await ok(gmS, 'token:delete', { tokenId: goblinTok });
    c = (await upd).combat;
    expect(c.combatants.map((x: any) => x.tokenId)).not.toContain(goblinTok);
    // O próximo apto é o oculto, que a Alice não vê.
    expect(c.activeCombatantId).toBeNull();
    expect((await state()).activeCombatantId).toBe(cid[hiddenTok]);

    const ended = nextEvent(aliceS, 'combat:updated');
    const lyraUpd = nextEvent(aliceS, 'actor:upserted');
    await ok(gmS, 'combat:end', { combatId });
    expect((await ended).combat).toBeNull();
    expect((await lyraUpd).actor.effects).toEqual([]);
    expect(await ok(gmS, 'combat:get', { sceneId })).toBeNull();
  });

  it('o estado da cena traz o combate', async () => {
    await ok(gmS, 'combat:add', { sceneId, tokenIds: [lyraTok] });
    const st = await ok(aliceS, 'scene:get', { sceneId });
    expect(st.combat.combatants).toHaveLength(1);
  });
});
