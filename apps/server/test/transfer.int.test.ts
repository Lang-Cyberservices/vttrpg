import type { Socket } from 'socket.io-client';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  imageForm,
  ok,
  registerUser,
  startTestServer,
  type Client,
  type TestServer,
} from './helpers.js';

type U = Client & { userId: number };

function zipForm(bytes: Uint8Array, name?: string): FormData {
  const form = new FormData();
  if (name) form.append('name', name);
  form.append('file', new Blob([bytes], { type: 'application/zip' }), 'campanha.zip');
  return form;
}

/** M6: export/import de campanha (RN-120..122). */
describe('export e import de campanha', () => {
  let server: TestServer;
  let gm: U, alice: U;
  let gmS: Socket, aliceS: Socket;
  let campaignId: number;
  let exported: Uint8Array;
  let ids: { goblin: number; lyra: number; scene: number; token: number; doc: number };

  beforeAll(async () => {
    server = await startTestServer();
    gm = await registerUser(server.baseUrl, 'Mestre');
    alice = await registerUser(server.baseUrl, 'Alice');
    campaignId = (await gm.post('/campaigns', { theater: false, name: 'A Mina', systemId: 'srd5' }))
      .body.campaign.id;
    const code = (await gm.post(`/campaigns/${campaignId}/invites`, {})).body.invite.code;
    await alice.post(`/invites/${code}/accept`);
    [gmS, aliceS] = await Promise.all([gm.socket(), alice.socket()]);
    for (const s of [gmS, aliceS]) await ok(s, 'campaign:join', { campaignId });

    const map = (await gm.request('POST', `/campaigns/${campaignId}/assets`, imageForm())).body
      .asset;
    const scene = await ok(gmS, 'scene:create', { name: 'Mina', mapAssetId: map.id });
    // Mapa alinhado à grade (deslocado e escalado).
    await ok(gmS, 'scene:update', {
      id: scene.id,
      version: scene.version,
      patch: { gridSize: 73, mapOffsetX: -12.5, mapOffsetY: 7.25, width: 1967, height: 1480 },
    });
    const floorId = scene.floors[0].id;
    await ok(gmS, 'wall:create', {
      sceneId: scene.id,
      floorId,
      walls: [{ x1: 0, y1: 0, x2: 100, y2: 0 }],
    });
    await ok(gmS, 'light:create', { sceneId: scene.id, floorId, x: 50, y: 50 });
    const { actorId: goblin } = await ok(gmS, 'compendium:actorFor', {
      source: 'pack:srd5-basico',
      key: 'goblin',
    });
    const lyra = await ok(aliceS, 'actor:create', { name: 'Lyra' });
    await ok(gmS, 'compendium:import', {
      source: 'pack:srd5-basico',
      keys: ['espada-longa'],
      actorId: lyra.id,
    });
    const token = await ok(gmS, 'token:create', { sceneId: scene.id, actorId: goblin, x: 0, y: 0 });
    await ok(gmS, 'effect:add', { actorId: lyra.id, name: 'Abençoada' });
    const doc = await ok(gmS, 'document:create', {
      title: 'Notas',
      visibility: 'all',
      content: `[Goblin](vtt:actor/${goblin}) na [mina](vtt:scene/${scene.id}).`,
    });
    const { source } = await ok(gmS, 'compendium:create', { scope: 'campaign', name: 'Meus' });
    await ok(gmS, 'entry:save', { compendiumId: Number(source.split(':')[1]), actorId: lyra.id });
    await ok(gmS, 'chat:send', { text: 'Olá, mesa!' });
    // M7: módulo ativo e macros viajam junto.
    await ok(gmS, 'module:enable', { moduleId: 'tabelas-exemplo', granted: [] });
    await ok(gmS, 'macro:create', {
      name: 'Ataque',
      kind: 'steps',
      shared: true,
      steps: [{ type: 'roll', formula: '1d20 + 5' }],
    });
    await ok(aliceS, 'macro:create', {
      name: 'Da Alice',
      kind: 'steps',
      steps: [{ type: 'roll', formula: '1d4' }],
    });
    ids = { goblin, lyra: lyra.id, scene: scene.id, token: token.id, doc: doc.id };
  });
  afterAll(async () => {
    gmS?.disconnect();
    aliceS?.disconnect();
    await server?.close();
  });

  it('só o mestre exporta', async () => {
    const res = await alice.raw('GET', `/campaigns/${campaignId}/export`);
    await res.arrayBuffer();
    expect(res.status).toBe(403);
  });

  it('exporta um zip versionado, sem e-mails (RN-120)', async () => {
    const res = await gm.raw('GET', `/campaigns/${campaignId}/export?chat=1`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toMatch(/attachment; filename="A-Mina-/);
    exported = new Uint8Array(await res.arrayBuffer());
    const files = unzipSync(exported);
    const manifest = JSON.parse(strFromU8(files['manifest.json']!));
    expect(manifest).toMatchObject({
      format: 'vttrpg-campaign',
      formatVersion: 1,
      system: { id: 'srd5' },
      modules: [{ id: 'tabelas-exemplo', version: '1.0.0' }],
    });
    expect(
      JSON.parse(strFromU8(files['macros.json']!))
        .map((m: any) => m.name)
        .sort(),
    ).toEqual(['Ataque', 'Da Alice']);
    expect(JSON.parse(strFromU8(files['modules.json']!))).toMatchObject([
      { id: 'tabelas-exemplo', version: '1.0.0' },
    ]);
    expect(manifest.counts).toMatchObject({ scenes: 1, actors: 2, documents: 1, assets: 1 });
    const members = strFromU8(files['members.json']!);
    expect(members).not.toMatch(/@/);
    expect(
      JSON.parse(members)
        .map((m: any) => m.role)
        .sort(),
    ).toEqual(['gm', 'player']);
    expect(Object.keys(files).filter((f) => f.startsWith('assets/'))).toHaveLength(1);
    expect(JSON.parse(strFromU8(files['chat.json']!))).toHaveLength(1);
  });

  it('a verificação mostra o relatório sem gravar nada', async () => {
    const before = (await gm.get('/campaigns')).body.campaigns.length;
    const res = await gm.request('POST', '/campaigns/import/check', zipForm(exported));
    expect(res.status).toBe(200);
    expect(res.body.report).toMatchObject({
      ok: true,
      name: 'A Mina',
      formatVersion: 1,
      system: { id: 'srd5', installed: '0.1.4' },
      errors: [],
    });
    expect(res.body.report.warnings.join(' ')).toMatch(/participante/);
    expect(res.body.report.warnings.join(' ')).toMatch(/'tabelas-exemplo' entra desativado/);
    expect((await gm.get('/campaigns')).body.campaigns.length).toBe(before);
  });

  it('importar cria uma campanha nova com ids novos e links refeitos (RN-121/122)', async () => {
    // Quem importa vira dono, mesmo não sendo o mestre original.
    const res = await alice.request(
      'POST',
      '/campaigns/import',
      zipForm(exported, 'A Mina (cópia)'),
    );
    expect(res.status).toBe(201);
    const newId = res.body.campaignId as number;
    expect(newId).not.toBe(campaignId);

    const s = await alice.socket();
    try {
      const joined = await ok(s, 'campaign:join', { campaignId: newId });
      expect(joined.campaign.name).toBe('A Mina (cópia)');
      expect(joined.me.role).toBe('gm');
      expect(joined.members).toHaveLength(1);

      const actors = await ok<any[]>(s, 'actor:list');
      expect(actors.map((a) => a.name).sort()).toEqual(['Goblin', 'Lyra']);
      const goblin = actors.find((a) => a.name === 'Goblin');
      const lyra = actors.find((a) => a.name === 'Lyra');
      expect(goblin.id).not.toBe(ids.goblin);
      expect(goblin.source.ref).toBe('pack:srd5-basico/goblin');
      expect(goblin.items).toHaveLength(2);
      expect(lyra.items.map((i: any) => i.name)).toEqual(['Espada longa']);
      expect(lyra.effects.map((e: any) => e.name)).toEqual(['Abençoada']);

      const [scene] = joined.scenes;
      expect(scene.id).not.toBe(ids.scene);
      const state = await ok(s, 'scene:get', { sceneId: scene.id });
      expect(state.scene).toMatchObject({
        gridSize: 73,
        mapOffsetX: -12.5,
        mapOffsetY: 7.25,
        width: 1967,
        height: 1480,
      });
      expect(state.walls).toHaveLength(1);
      expect(state.lights).toHaveLength(1);
      expect(state.tokens).toHaveLength(1);
      expect(state.tokens[0].actorId).toBe(goblin.id);
      const mapUrl = state.scene.floors[0].mapUrl as string;
      expect(mapUrl).toMatch(/^\/api\/assets\/\d+$/);
      const img = await alice.raw('GET', mapUrl.replace('/api', ''));
      expect(img.status).toBe(200);
      await img.arrayBuffer();

      const [doc] = await ok<any[]>(s, 'document:list');
      const full = await ok(s, 'document:get', { id: doc.id });
      expect(full.content).toBe(
        `[Goblin](vtt:actor/${goblin.id}) na [mina](vtt:scene/${scene.id}).`,
      );
      const notes = await ok<any[]>(s, 'document:notes', { type: 'actor', id: goblin.id });
      expect(notes.map((n) => n.id)).toEqual([doc.id]);
      expect((await ok<any[]>(s, 'document:versions', { id: doc.id })).length).toBeGreaterThan(0);

      const sources = await ok<any[]>(s, 'compendium:list');
      expect(sources.find((x) => x.kind === 'campaign')).toMatchObject({ counts: { actor: 1 } });
      const mods = await ok(s, 'module:list');
      expect(mods.active).toEqual([]);
      expect(mods.campaign).toMatchObject([{ moduleId: 'tabelas-exemplo', enabled: false }]);
      const macroList = await ok(s, 'macro:list');
      expect(macroList.macros.map((m: any) => [m.name, m.ownerId]).sort()).toEqual([
        ['Ataque', alice.userId],
        ['Da Alice', alice.userId],
      ]);
      const chat = await ok(s, 'chat:history', {});
      expect((chat.messages ?? chat).some((m: any) => m.text === 'Olá, mesa!')).toBe(true);
    } finally {
      s.disconnect();
    }

    // A campanha original não mudou.
    const original = await ok<any[]>(gmS, 'actor:list');
    expect(original.map((a) => a.id).sort()).toEqual([ids.goblin, ids.lyra].sort());
  });

  it('recusa formato desconhecido, sistema ausente e arquivos que não são zip', async () => {
    const files = unzipSync(exported);
    const check = async (bytes: Uint8Array) =>
      (await gm.request('POST', '/campaigns/import/check', zipForm(bytes))).body;

    const manifest = JSON.parse(strFromU8(files['manifest.json']!));
    const future = zipSync({
      ...files,
      'manifest.json': strToU8(JSON.stringify({ ...manifest, formatVersion: 99 })),
    });
    expect((await check(future)).report.errors.join(' ')).toMatch(/99/);

    const noManifest = Object.fromEntries(
      Object.entries(files).filter(([name]) => name !== 'manifest.json'),
    );
    expect((await check(zipSync(noManifest))).report.errors.join(' ')).toMatch(/manifest/);

    const campaign = JSON.parse(strFromU8(files['campaign.json']!));
    const missing = zipSync({
      ...files,
      'campaign.json': strToU8(JSON.stringify({ ...campaign, systemId: 'nao-existe' })),
    });
    const r = await check(missing);
    expect(r.report.ok).toBe(false);
    expect(r.report.errors.join(' ')).toMatch(/nao-existe/);
    const refused = await gm.request('POST', '/campaigns/import', zipForm(missing));
    expect(refused.status).toBe(400);

    // Nomes com caminho são ignorados (nada é gravado pelo nome do arquivo).
    const sneaky = zipSync({ ...files, '../../fora.json': strToU8('{}') });
    expect((await check(sneaky)).report.ok).toBe(true);

    const junk = await gm.request(
      'POST',
      '/campaigns/import/check',
      zipForm(strToU8('não sou zip')),
    );
    expect(junk.body.report).toMatchObject({ ok: false });
    expect(junk.body.report.errors.join(' ')).toMatch(/manifest/);
  });
});
