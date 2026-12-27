import { cp, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

const repoSystems = fileURLToPath(new URL('../../../systems', import.meta.url));

/** Pasta de sistemas: os do repositório mais alguns de teste. */
async function systemsFixture(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'vttrpg-systems-'));
  await cp(repoSystems, dir, { recursive: true });
  const write = async (id: string, manifest: unknown) => {
    await mkdir(join(dir, id));
    await writeFile(
      join(dir, id, 'system.json'),
      typeof manifest === 'string' ? manifest : JSON.stringify(manifest),
    );
  };
  const base = { author: 't', version: '1.0.0', minPlatformVersion: '0.3.0' };
  await write('mini', {
    ...base,
    id: 'mini',
    name: 'Mini',
    fields: [
      { key: 'pv', label: 'PV', type: 'resource', default: 5, defaultMax: 5 },
      { key: 'sorte', label: 'Sorte', type: 'number', default: 3 },
    ],
    actorTypes: [{ id: 'heroi', label: 'Herói', fields: ['pv', 'sorte'], playerCreatable: true }],
  });
  await write('futuro', {
    ...base,
    id: 'futuro',
    name: 'Futuro',
    minPlatformVersion: '0.9.0',
    fields: [],
    actorTypes: [{ id: 'a', label: 'A' }],
  });
  await write('quebrado', '{ isto não é json');
  await write('dependente', {
    ...base,
    id: 'dependente',
    name: 'Dependente',
    dependencies: [{ id: 'inexistente', version: '^1.0.0' }],
    fields: [],
    actorTypes: [{ id: 'a', label: 'A' }],
  });
  return dir;
}

/**
 * Critério do M3: dois sistemas diferentes rodam no mesmo servidor sem mudar
 * o núcleo. Mais ações declarativas, @campos em rolagens, troca de sistema e
 * versões incompatíveis.
 */
describe('sistemas plugáveis', () => {
  let server: TestServer;
  let gm: U, alice: U;
  let gmS: Socket, aliceS: Socket;
  let simpleId: number, srdId: number;
  let heroId: number;

  const ack = async <T = any>(s: Socket, event: string, payload: unknown = {}) =>
    (await s.timeout(5000).emitWithAck(event, payload)) as
      { ok: true; data: T } | { ok: false; error: string; message: string; details?: any };
  const ok = async <T = any>(s: Socket, event: string, payload: unknown = {}): Promise<T> => {
    const res = await ack<T>(s, event, payload);
    if (!res.ok) throw new Error(`${event} falhou: ${res.error} ${res.message}`);
    return res.data;
  };
  const join_ = (s: Socket, campaignId: number) => ok(s, 'campaign:join', { campaignId });

  beforeAll(async () => {
    server = await startTestServer({ SYSTEMS_DIR: await systemsFixture() });
    gm = await registerUser(server.baseUrl, 'Mestre');
    alice = await registerUser(server.baseUrl, 'Alice');
    simpleId = (await gm.post('/campaigns', { theater: false, name: 'Simples' })).body.campaign.id;
    srdId = (await gm.post('/campaigns', { theater: false, name: 'SRD', systemId: 'srd5' })).body
      .campaign.id;
    for (const id of [simpleId, srdId]) {
      const code = (await gm.post(`/campaigns/${id}/invites`, {})).body.invite.code;
      await alice.post(`/invites/${code}/accept`);
    }
    [gmS, aliceS] = await Promise.all([gm.socket(), alice.socket()]);
  });

  afterAll(async () => {
    for (const s of [gmS, aliceS]) s?.disconnect();
    await server?.close();
  });

  it('lista os sistemas instalados com o estado de cada um', async () => {
    const { body } = await alice.get('/systems');
    const byId = Object.fromEntries(body.systems.map((s: any) => [s.id, s]));
    expect(byId.simple.status).toBe('ok');
    expect(byId.srd5).toMatchObject({ status: 'ok', license: 'CC-BY-4.0' });
    expect(byId.srd5.attribution).toMatch(/System Reference Document 5\.1/);
    expect(byId.futuro.status).toBe('incompatible');
    expect(byId.quebrado.status).toBe('invalid');
    expect(byId.dependente.status).toBe('missing-dependency');

    const bad = await gm.post('/campaigns', { theater: false, name: 'X', systemId: 'futuro' });
    expect(bad.status).toBe(400);
  });

  it('duas campanhas com sistemas diferentes no mesmo servidor', async () => {
    const simple = await join_(aliceS, simpleId);
    expect(simple.system).toMatchObject({ systemId: 'simple', customizable: true });
    const a = await ok(aliceS, 'actor:create', { name: 'Ana' });
    expect(a.type).toBe('pc');
    expect(Object.keys(a.values)).toContain('pv.value');
    expect(Object.keys(a.values)).not.toContain('for_mod');

    const srd = await join_(aliceS, srdId);
    expect(srd.system).toMatchObject({
      systemId: 'srd5',
      customizable: false,
      upgradeRequired: null,
    });
    const pc = srd.system.actorTypes.find((t: any) => t.id === 'pc');
    expect(pc.sheet.tabs.length).toBeGreaterThan(1);
    expect(pc.actions.map((x: any) => x.id)).toContain('descanso_longo');
    // Campos só do mestre não chegam ao jogador.
    const npc = srd.system.actorTypes.find((t: any) => t.id === 'npc');
    expect(npc.fields.map((f: any) => f.key)).not.toContain('nd');

    const hero = await ok(aliceS, 'actor:create', { name: 'Lyra' });
    heroId = hero.id;
    expect(hero.type).toBe('pc');
    expect(hero.values).toMatchObject({ for: 10, for_mod: 0, prof: 2, 'pv.value': 8 });
    // Jogador não cria criaturas neste sistema; tipo inexistente é recusado.
    expect(await ack(aliceS, 'actor:create', { name: 'Lobo', type: 'npc' })).toMatchObject({
      ok: false,
      error: 'forbidden',
    });
    expect(await ack(aliceS, 'actor:create', { name: 'X', type: 'dragao' })).toMatchObject({
      ok: false,
      error: 'bad_request',
    });
    // O schema fixo não é editável; configurações são.
    expect(
      await ack(gmS, 'system:update', { version: srd.system.version, config: { fields: [] } }),
    ).toMatchObject({ ok: false });

    const updated = await ok(aliceS, 'sheet:update', {
      actorId: heroId,
      changes: { for: 16, nivel: 5, atletismo_prof: true },
    });
    expect(updated.actor.values).toMatchObject({ for_mod: 3, prof: 3, atletismo: 6 });
  });

  it('rolagem usa @campos da ficha que quem rola pode ver', async () => {
    await join_(aliceS, srdId);
    const msg = await ok(aliceS, 'roll', {
      expression: '1d20 + @for_mod + @prof',
      actorId: heroId,
    });
    expect(msg.roll.expression.replace(/\s/g, '')).toBe('1d20+3+3');
    expect(msg.roll.total).toBeGreaterThanOrEqual(7);
    expect(await ack(aliceS, 'roll', { expression: '1d20 + @for_mod' })).toMatchObject({
      ok: false,
      error: 'bad_request',
    });
    expect(
      await ack(aliceS, 'roll', { expression: '1d20 + @nada', actorId: heroId }),
    ).toMatchObject({ ok: false, error: 'bad_request' });
  });

  it('ações declarativas rolam, alteram a ficha e escrevem no chat', async () => {
    await join_(gmS, srdId);
    await join_(aliceS, srdId);
    await ok(aliceS, 'sheet:update', { actorId: heroId, changes: { 'pv.value': 2 } });

    const check = await ok(aliceS, 'action:run', {
      actorId: heroId,
      actionId: 'pericia_atletismo',
    });
    expect(check.rolls).toHaveLength(1);
    expect(check.rolls[0].total).toBeGreaterThanOrEqual(7);
    expect(check.changes).toEqual([]);

    const gmSees = nextEvent(gmS, 'actor:upserted');
    const rest = await ok(aliceS, 'action:run', { actorId: heroId, actionId: 'descanso_longo' });
    expect(rest.changes).toContainEqual({ path: 'pv.value', from: 2, to: 8 });
    expect((await gmSees).actor.values['pv.value']).toBe(8);

    // Dado de vida: gasta 1 (mínimo 0) e cura até o máximo.
    await ok(aliceS, 'sheet:update', { actorId: heroId, changes: { 'pv.value': 1 } });
    const hd = await ok(aliceS, 'action:run', { actorId: heroId, actionId: 'dado_vida' });
    expect(hd.rolls).toHaveLength(1);
    const after = (await ok(aliceS, 'actor:list')).find((x: any) => x.id === heroId);
    const spent = hd.changes.find((c: any) => c.path === 'dados_vida.value');
    expect(spent.to).toBe(spent.from - 1);
    expect(after.values['dados_vida.value']).toBe(spent.to);
    expect(after.values['pv.value']).toBeLessThanOrEqual(8);
    expect(after.values['pv.value']).toBe(Math.min(8, 1 + Math.max(0, hd.rolls[0].total)));

    // Configuração do sistema muda o comportamento (média em vez de rolar).
    const sys = await ok(gmS, 'system:get');
    await ok(gmS, 'system:settings', { version: sys.version, settings: { dv_medio: true } });
    await ok(aliceS, 'sheet:update', { actorId: heroId, changes: { 'pv.value': 1 } });
    await ok(aliceS, 'action:run', { actorId: heroId, actionId: 'dado_vida' });
    const avg = (await ok(aliceS, 'actor:list')).find((x: any) => x.id === heroId);
    expect(avg.values['pv.value']).toBe(1 + 5 + 0); // floor(8/2)+1 + mod CON 0

    // Ação fora do tipo, e quem não é dono, não executam.
    expect(
      await ack(aliceS, 'action:run', { actorId: heroId, actionId: 'teste_npc' }),
    ).toMatchObject({ ok: false, error: 'bad_request' });
    const wolf = await ok(gmS, 'actor:create', { name: 'Lobo', type: 'npc' });
    await ok(gmS, 'actor:update', {
      id: wolf.id,
      version: wolf.version,
      patch: { defaultOwnership: 'observer' },
    });
    expect(
      await ack(aliceS, 'action:run', { actorId: wolf.id, actionId: 'teste_npc' }),
    ).toMatchObject({ ok: false, error: 'forbidden' });
    expect(
      (await ok(gmS, 'action:run', { actorId: wolf.id, actionId: 'teste_npc' })).rolls,
    ).toHaveLength(1);
  });

  it('trocar de sistema confere tipos e guarda os valores', async () => {
    await join_(gmS, simpleId);
    const check = await gm.post(`/campaigns/${simpleId}/system/check`, { systemId: 'mini' });
    expect(check.body.report).toMatchObject({ ok: false, missingTypes: ['pc'] });
    expect(
      (await alice.post(`/campaigns/${simpleId}/system/check`, { systemId: 'mini' })).status,
    ).toBe(403);
    expect((await gm.post(`/campaigns/${simpleId}/system`, { systemId: 'mini' })).status).toBe(400);

    const gmGot = nextEvent(gmS, 'system:updated');
    const applied = await gm.post(`/campaigns/${simpleId}/system`, {
      systemId: 'mini',
      typeMap: { pc: 'heroi' },
    });
    expect(applied.status).toBe(200);
    expect(applied.body.campaign.systemId).toBe('mini');
    expect((await gmGot).system.systemId).toBe('mini');

    const actors = await ok(gmS, 'actor:list');
    const ana = actors.find((a: any) => a.name === 'Ana');
    expect(ana.type).toBe('heroi');
    expect(ana.values).toMatchObject({ 'pv.value': 10, sorte: 3 });

    // Voltar traz a ficha anterior de volta.
    const back = await gm.post(`/campaigns/${simpleId}/system`, {
      systemId: 'simple',
      typeMap: { heroi: 'pc' },
    });
    expect(back.status).toBe(200);
    const again = (await ok(gmS, 'actor:list')).find((a: any) => a.name === 'Ana');
    expect(again).toMatchObject({ type: 'pc' });
    expect(Object.keys(again.values)).toContain('notas');
  });

  it('versão incompatível do sistema bloqueia escrita até o mestre confirmar', async () => {
    await server.ctx.db
      .update(campaigns)
      .set({ systemVersion: '0.0.1' })
      .where(eq(campaigns.id, srdId));
    const joined = await join_(aliceS, srdId);
    expect(joined.system.upgradeRequired).toEqual({ from: '0.0.1', to: '0.1.4' });
    expect(
      await ack(aliceS, 'sheet:update', { actorId: heroId, changes: { 'pv.value': 3 } }),
    ).toMatchObject({ ok: false, error: 'system_upgrade_required' });

    const report = await gm.post(`/campaigns/${srdId}/system/check`, { systemId: 'srd5' });
    expect(report.body.report).toMatchObject({ ok: true, upgrade: { from: '0.0.1', to: '0.1.4' } });
    expect((await gm.post(`/campaigns/${srdId}/system`, { systemId: 'srd5' })).status).toBe(200);
    // Já atualizado: trocar para o mesmo sistema de novo não faz sentido.
    expect((await gm.post(`/campaigns/${srdId}/system`, { systemId: 'srd5' })).status).toBe(400);

    await join_(aliceS, srdId);
    await ok(aliceS, 'sheet:update', { actorId: heroId, changes: { 'pv.value': 3 } });
  });
});
