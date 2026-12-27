import { eq } from 'drizzle-orm';
import type { Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { campaigns } from '../src/db/schema.js';
import {
  nextEvent,
  registerUser,
  startTestServer,
  type Client,
  type TestServer,
} from './helpers.js';

type U = Client & { userId: number };

/** Inventário com espaços, quantidades e modificadores automáticos (RN-040..045). */
describe('inventário e modificadores', () => {
  let server: TestServer;
  let gm: U, alice: U, bob: U;
  let gmS: Socket, aliceS: Socket, bobS: Socket;
  let campaignId: number;
  let lyraId: number;

  const ack = async <T = any>(s: Socket, event: string, payload: unknown = {}) =>
    (await s.timeout(5000).emitWithAck(event, payload)) as
      { ok: true; data: T } | { ok: false; error: string; message: string };
  const ok = async <T = any>(s: Socket, event: string, payload: unknown = {}): Promise<T> => {
    const res = await ack<T>(s, event, payload);
    if (!res.ok) throw new Error(`${event} falhou: ${res.error} ${res.message}`);
    return res.data;
  };
  const lyra = async (s: Socket = aliceS) =>
    (await ok(s, 'actor:list')).find((a: any) => a.id === lyraId);
  const item = async (name: string) => (await lyra()).items.find((i: any) => i.name === name);

  beforeAll(async () => {
    server = await startTestServer();
    gm = await registerUser(server.baseUrl, 'Mestre');
    alice = await registerUser(server.baseUrl, 'Alice');
    bob = await registerUser(server.baseUrl, 'Bob');
    campaignId = (await gm.post('/campaigns', { theater: false, name: 'Itens', systemId: 'srd5' }))
      .body.campaign.id;
    for (const u of [alice, bob]) {
      const code = (await gm.post(`/campaigns/${campaignId}/invites`, {})).body.invite.code;
      await u.post(`/invites/${code}/accept`);
    }
    [gmS, aliceS, bobS] = await Promise.all([gm.socket(), alice.socket(), bob.socket()]);
    for (const s of [gmS, aliceS, bobS]) await ok(s, 'campaign:join', { campaignId });
    lyraId = (await ok(aliceS, 'actor:create', { name: 'Lyra' })).id;
    await ok(aliceS, 'sheet:update', { actorId: lyraId, changes: { des: 16, ca: 10 } });
  });

  afterAll(async () => {
    for (const s of [gmS, aliceS, bobS]) s?.disconnect();
    await server?.close();
  });

  it('armadura equipada define a CA; a ficha guarda só o valor base', async () => {
    await ok(aliceS, 'item:create', {
      actorId: lyraId,
      type: 'armadura',
      name: 'Couro batido',
      data: { ca_base: 12, des_max: 2 },
    });
    const armor = await item('Couro batido');
    expect(armor).toMatchObject({ slot: null, data: { ca_base: 12, des_max: 2 } });
    expect((await lyra()).values.ca).toBe(10);

    expect(
      await ack(aliceS, 'item:move', { id: armor.id, version: armor.version, slot: 'cabeca' }),
    ).toMatchObject({ ok: false, error: 'bad_request' });
    const upd = nextEvent(aliceS, 'actor:upserted');
    await ok(aliceS, 'item:move', { id: armor.id, version: armor.version, slot: 'armadura' });
    const a = (await upd).actor;
    // 12 + min(des_mod 3, máx. 2)
    expect(a.values.ca).toBe(14);
    expect(a.base.ca).toBe(10);
    expect(a.modifiers.ca).toEqual([{ source: 'Couro batido', op: 'set', value: 14 }]);

    // Editar a CA mexe no base; a armadura continua valendo.
    await ok(aliceS, 'sheet:update', { actorId: lyraId, changes: { ca: 11 } });
    const b = await lyra();
    expect(b.values.ca).toBe(14);
    expect(b.base.ca).toBe(11);
    const hist = await ok(aliceS, 'actor:history', { actorId: lyraId });
    const caChanges = hist.flatMap((e: any) => e.changes).filter((c: any) => c.path === 'ca');
    expect(caChanges.map((c: any) => c.to)).toEqual([11]);
  });

  it('escudo soma; espaço cheio recusa', async () => {
    for (const name of ['Escudo', 'Broquel']) {
      await ok(aliceS, 'item:create', { actorId: lyraId, type: 'escudo', name, data: {} });
    }
    const shield = await item('Escudo');
    await ok(aliceS, 'item:move', {
      id: shield.id,
      version: shield.version,
      slot: 'mao_secundaria',
    });
    expect((await lyra()).values.ca).toBe(16);
    const other = await item('Broquel');
    expect(
      await ack(aliceS, 'item:move', {
        id: other.id,
        version: other.version,
        slot: 'mao_secundaria',
      }),
    ).toMatchObject({ ok: false, error: 'slot_full' });
    // Guardar a armadura: volta ao base + escudo.
    const armor = await item('Couro batido');
    await ok(aliceS, 'item:move', { id: armor.id, version: armor.version, slot: null });
    expect((await lyra()).values.ca).toBe(13);
  });

  it('condição do sistema aplica modificador (agarrado zera o deslocamento)', async () => {
    const e = await ok(aliceS, 'effect:add', { actorId: lyraId, conditionId: 'agarrado' });
    const a = await lyra();
    expect(a.values.deslocamento).toBe(0);
    expect(a.base.deslocamento).toBe(9);
    await ok(aliceS, 'effect:remove', { id: e.id });
    expect((await lyra()).values.deslocamento).toBe(9);
    // Efeito oculto só o mestre cria.
    expect(
      await ack(aliceS, 'effect:add', { actorId: lyraId, name: 'Maldição', hidden: true }),
    ).toMatchObject({ ok: false, error: 'forbidden' });
  });

  it('poção: beber gasta e cura; a última some', async () => {
    await ok(aliceS, 'sheet:update', { actorId: lyraId, changes: { 'pv.value': 1, 'pv.max': 30 } });
    await ok(aliceS, 'item:create', {
      actorId: lyraId,
      type: 'pocao',
      name: 'Poção de cura',
      quantity: 2,
      data: { cura: '2d4+2' },
    });
    let potion = await item('Poção de cura');
    expect(potion.quantity).toBe(2);
    const msgs: any[] = [];
    const listener = (p: any) => msgs.push(p.message);
    aliceS.on('chat:message', listener);
    const res = await ok(aliceS, 'item:use', { id: potion.id, actionId: 'pocao_beber' });
    expect(res.rolls[0].total).toBeGreaterThanOrEqual(4);
    let a = await lyra();
    expect(a.values['pv.value']).toBe(1 + res.rolls[0].total);
    expect(a.items.find((i: any) => i.id === potion.id).quantity).toBe(1);

    await ok(aliceS, 'item:use', { id: potion.id, actionId: 'pocao_beber' });
    a = await lyra();
    expect(a.items.find((i: any) => i.id === potion.id)).toBeUndefined();
    expect(await ack(aliceS, 'item:use', { id: potion.id, actionId: 'pocao_beber' })).toMatchObject(
      {
        ok: false,
        error: 'not_found',
      },
    );
    aliceS.off('chat:message', listener);
    expect(msgs.some((m) => /bebe Poção de cura/.test(m.text ?? ''))).toBe(true);
    potion = null;
  });

  it('arma: rola o dano do texto do item', async () => {
    await ok(aliceS, 'item:create', {
      actorId: lyraId,
      type: 'arma',
      name: 'Espada longa',
      data: { dano: '1d8' },
    });
    const sword = await item('Espada longa');
    const msg = nextEvent(aliceS, 'chat:message');
    const res = await ok(aliceS, 'item:use', { id: sword.id, actionId: 'arma_dano' });
    const m = (await msg).message;
    expect(m.text).toBe('Lyra: Espada longa — Dano');
    expect(m.roll.expression).toBe('(1d8)+0');
    expect(res.rolls[0].total).toBeGreaterThanOrEqual(1);
    // Texto que não é dado dá erro claro.
    await ok(aliceS, 'item:update', {
      id: sword.id,
      version: sword.version,
      patch: { data: { dano: 'muito' } },
    });
    const bad = await ack(aliceS, 'item:use', { id: sword.id, actionId: 'arma_dano' });
    expect(bad).toMatchObject({ ok: false, error: 'bad_request' });
    expect((bad as any).message).toMatch(/@_item\.dano/);
  });

  it('@campo de texto em rolagens do chat (dano do NPC)', async () => {
    const goblin = await ok(gmS, 'actor:create', { name: 'Goblin', type: 'npc' });
    await ok(gmS, 'sheet:update', { actorId: goblin.id, changes: { dano_npc: '1d6+2' } });
    const m = await ok(gmS, 'roll', { expression: '@dano_npc', actorId: goblin.id });
    expect(m.roll.expression).toBe('(1d6+2)');
  });

  it('quem não é dono não mexe no inventário; limitado não vê itens', async () => {
    const sword = await item('Espada longa');
    expect(await ack(bobS, 'item:delete', { id: sword.id })).toMatchObject({ ok: false });
    expect(
      await ack(bobS, 'item:create', { actorId: lyraId, type: 'arma', name: 'X', data: {} }),
    ).toMatchObject({ ok: false });
    const seen = await lyra(bobS);
    expect(seen.items).toEqual([]);
    // Tipo de item não permitido para o tipo de ator.
    const goblin = (await ok(gmS, 'actor:list')).find((a: any) => a.name === 'Goblin');
    expect(
      await ack(gmS, 'item:create', { actorId: goblin.id, type: 'pocao', name: 'P', data: {} }),
    ).toMatchObject({ ok: false, error: 'bad_request' });
  });

  it('campanha criada com srd5 0.1.1 sobe para a 0.1.x atual sem confirmação', async () => {
    await server.ctx.db
      .update(campaigns)
      .set({ systemVersion: '0.1.1' })
      .where(eq(campaigns.id, campaignId));
    const joined = await ok(gmS, 'campaign:join', { campaignId });
    expect(joined.system.upgradeRequired).toBeNull();
  });
});
