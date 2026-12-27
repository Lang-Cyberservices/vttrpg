import type { Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ack,
  imageForm,
  ok,
  registerUser,
  startTestServer,
  type Client,
  type TestServer,
} from './helpers.js';

type U = Client & { userId: number };
const PACK = 'pack:srd5-basico';

/** M6: compêndios (RN-080..084). Critério: importar uma criatura e usá-la na cena. */
describe('compêndios', () => {
  let server: TestServer;
  let gm: U, alice: U;
  let gmS: Socket, aliceS: Socket;
  let campaignId: number, sceneId: number;

  beforeAll(async () => {
    server = await startTestServer();
    gm = await registerUser(server.baseUrl, 'Mestre');
    alice = await registerUser(server.baseUrl, 'Alice');
    campaignId = (
      await gm.post('/campaigns', { theater: false, name: 'Compêndios', systemId: 'srd5' })
    ).body.campaign.id;
    const code = (await gm.post(`/campaigns/${campaignId}/invites`, {})).body.invite.code;
    await alice.post(`/invites/${code}/accept`);
    [gmS, aliceS] = await Promise.all([gm.socket(), alice.socket()]);
    for (const s of [gmS, aliceS]) await ok(s, 'campaign:join', { campaignId });
    sceneId = (await ok(gmS, 'scene:create', { name: 'Floresta' })).id;
  });
  afterAll(async () => {
    gmS?.disconnect();
    aliceS?.disconnect();
    await server?.close();
  });

  it('o pacote srd5-basico aparece para o mestre com licença e contagens', async () => {
    const sources = await ok<any[]>(gmS, 'compendium:list');
    const pack = sources.find((s) => s.source === PACK);
    expect(pack).toMatchObject({ kind: 'pack', license: 'CC-BY-4.0', editable: false, errors: [] });
    expect(pack.counts).toEqual({ actor: 12, item: 38, document: 1 });
    expect(pack.attribution).toMatch(/SRD 5\.1/);
    // Jogador não vê pacotes (só o mestre importa).
    const theirs = await ok<any[]>(aliceS, 'compendium:list');
    expect(theirs.some((s) => s.source === PACK)).toBe(false);
    expect((await ack(aliceS, 'compendium:entries', { source: PACK })).ok).toBe(false);
  });

  it('lista, filtra e mostra a prévia de uma entrada', async () => {
    const actorsPage = await ok(gmS, 'compendium:entries', { source: PACK, kind: 'actor' });
    expect(actorsPage.total).toBe(12);
    const search = await ok(gmS, 'compendium:entries', { source: PACK, q: 'gob' });
    expect(search.entries.map((e: any) => e.key)).toEqual(['goblin']);
    const goblin = await ok(gmS, 'compendium:entry', { source: PACK, key: 'goblin' });
    expect(goblin.content).toMatchObject({ kind: 'actor', type: 'npc' });
    expect(goblin.content.data['pv_npc.max']).toBe(7);
    expect(goblin.content.items.map((i: any) => i.name)).toEqual(['Cimitarra', 'Arco curto']);
    expect(goblin.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('critério do M6: arrastar o goblin para a cena e rolar o ataque', async () => {
    const first = await ok(gmS, 'compendium:actorFor', { source: PACK, key: 'goblin' });
    expect(first.created).toBe(true);
    // A segunda vez reaproveita o mesmo ator.
    const again = await ok(gmS, 'compendium:actorFor', { source: PACK, key: 'goblin' });
    expect(again).toEqual({ actorId: first.actorId, created: false });

    const token = await ok(gmS, 'token:create', { sceneId, actorId: first.actorId, x: 70, y: 70 });
    expect(token.actorLink).toBe(false);
    const [actor] = (await ok(gmS, 'actor:list')).filter((a: any) => a.id === first.actorId);
    expect(actor.source).toMatchObject({ ref: `${PACK}/goblin` });
    expect(actor.items).toHaveLength(2);
    expect(actor.values['ca']).toBe(15);

    const scimitar = actor.items.find((i: any) => i.name === 'Cimitarra');
    const used = await ok(gmS, 'item:use', {
      id: scimitar.id,
      actionId: 'ataque_criatura_ataque',
      tokenId: token.id,
    });
    expect(used.rolls).toHaveLength(1);
    expect(used.rolls[0].total).toBeGreaterThanOrEqual(5);
    expect(used.rolls[0].total).toBeLessThanOrEqual(24);
  });

  it('importa um item para o inventário de um ator', async () => {
    const lyra = await ok(aliceS, 'actor:create', { name: 'Lyra' });
    const res = await ok(gmS, 'compendium:import', {
      source: PACK,
      keys: ['cota-malha'],
      actorId: lyra.id,
    });
    expect(res.itemIds).toHaveLength(1);
    const [me] = (await ok(aliceS, 'actor:list')).filter((a: any) => a.id === lyra.id);
    expect(me.items.map((i: any) => i.name)).toContain('Cota de malha');
    // Magia não serve para npc: recusada pelo sistema.
    const goblin = (await ok(gmS, 'actor:list')).find((a: any) => a.name === 'Goblin');
    const bad = await ack(gmS, 'compendium:import', {
      source: PACK,
      keys: ['bola-de-fogo'],
      actorId: goblin.id,
    });
    expect(bad.ok).toBe(false);
  });

  it('jogador não importa nem lê compêndio oculto', async () => {
    const { source } = await ok(gmS, 'compendium:create', { scope: 'campaign', name: 'Segredos' });
    expect((await ack(aliceS, 'compendium:entries', { source })).ok).toBe(false);
    expect((await ack(aliceS, 'compendium:import', { source: PACK, keys: ['goblin'] })).ok).toBe(
      false,
    );
    const list = await ok<any[]>(aliceS, 'compendium:list');
    expect(list.some((s) => s.source === source)).toBe(false);
  });

  it('salvar no compêndio, atualizar a origem e confirmar a atualização (RN-083)', async () => {
    const { source } = await ok(gmS, 'compendium:create', {
      scope: 'campaign',
      name: 'Vilões',
      playerVisible: true,
    });
    const compendiumId = Number(source.split(':')[1]);
    const chief = await ok(gmS, 'actor:create', { name: 'Chefe', type: 'npc' });
    await ok(gmS, 'sheet:update', {
      actorId: chief.id,
      changes: { ca: 16, nd: 3, notas_mestre: 'segredo' },
    });
    await ok(gmS, 'item:create', {
      actorId: chief.id,
      type: 'ataque_criatura',
      name: 'Machado',
      data: { bonus_ataque: 5, dano: '1d12+3' },
    });
    const saved = await ok(gmS, 'entry:save', { compendiumId, actorId: chief.id });

    // Jogador vê o compêndio visível, mas sem os campos do mestre.
    const forAlice = await ok(aliceS, 'compendium:entry', { source, key: saved.key });
    expect(forAlice.content.data.ca).toBe(16);
    expect(forAlice.content.data.notas_mestre).toBeUndefined();
    expect(forAlice.content.data.nd).toBeUndefined();

    const imported = await ok(gmS, 'compendium:import', { source, keys: [saved.key] });
    const copyId = imported.actorIds[0];
    let status = await ok(gmS, 'actor:sourceStatus', { actorId: copyId });
    expect(status).toMatchObject({ available: true, updateAvailable: false });

    // A origem muda (sobrescrever a entrada) e a cópia é avisada.
    await ok(gmS, 'sheet:update', { actorId: chief.id, changes: { ca: 18 } });
    await ok(gmS, 'entry:save', { compendiumId, actorId: chief.id, entryId: Number(saved.key) });
    status = await ok(gmS, 'actor:sourceStatus', { actorId: copyId });
    expect(status.updateAvailable).toBe(true);
    expect(status.changed).toContain('ca');

    const copy = (await ok(gmS, 'actor:list')).find((a: any) => a.id === copyId);
    expect(copy.values.ca).toBe(16);
    // Sem confirmação explícita não atualiza.
    const refused = await ack(gmS, 'actor:updateFromSource', {
      actorId: copyId,
      version: copy.version,
    });
    expect(refused.ok).toBe(false);
    await ok(gmS, 'actor:updateFromSource', {
      actorId: copyId,
      version: copy.version,
      confirm: true,
    });
    const after = (await ok(gmS, 'actor:list')).find((a: any) => a.id === copyId);
    expect(after.values.ca).toBe(18);
    expect(after.items.map((i: any) => i.name)).toEqual(['Machado']);
    status = await ok(gmS, 'actor:sourceStatus', { actorId: copyId });
    expect(status.updateAvailable).toBe(false);
    const history = await ok(gmS, 'actor:history', { actorId: copyId });
    expect(history[0].changes.some((c: any) => c.path === '@source')).toBe(true);
  });

  it('a biblioteca pessoal é só do dono e leva o ator (com imagem) para outra campanha', async () => {
    const up = await gm.request('POST', `/campaigns/${campaignId}/assets`, imageForm());
    const hero = await ok(gmS, 'actor:create', { name: 'Heroína' });
    await ok(gmS, 'actor:update', {
      id: hero.id,
      version: hero.version,
      patch: { imageAssetId: up.body.asset.id },
    });
    const { source } = await ok(gmS, 'compendium:create', { scope: 'user', name: 'Minha' });
    const saved = await ok(gmS, 'entry:save', {
      compendiumId: Number(source.split(':')[1]),
      actorId: hero.id,
    });
    expect((await ack(aliceS, 'compendium:entries', { source })).ok).toBe(false);

    const other = (await gm.post('/campaigns', { theater: false, name: 'Outra', systemId: 'srd5' }))
      .body.campaign.id;
    const s2 = await gm.socket();
    try {
      await ok(s2, 'campaign:join', { campaignId: other });
      const list = await ok<any[]>(s2, 'compendium:list');
      expect(list.some((s) => s.source === source)).toBe(true);
      const res = await ok(s2, 'compendium:import', { source, keys: [saved.key] });
      const [copy] = (await ok(s2, 'actor:list')).filter((a: any) => a.id === res.actorIds[0]);
      expect(copy.name).toBe('Heroína');
      expect(copy.imageUrl).toMatch(/^\/api\/assets\/\d+$/);
      expect(copy.imageUrl).not.toBe(`/api/assets/${up.body.asset.id}`);
      const img = await gm.raw('GET', copy.imageUrl.replace('/api', ''));
      expect(img.status).toBe(200);
      expect(Buffer.from(await img.arrayBuffer()).length).toBeGreaterThan(0);
    } finally {
      s2.disconnect();
    }
  });
});
