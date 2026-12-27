import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { eq } from 'drizzle-orm';
import type { Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { users } from '../src/db/schema.js';
import {
  readPackageDir,
  readPackageZip,
  sha256,
  zipPackage,
  type PackageFiles,
} from '../src/packages/format.js';
import { createServer, type ServerHandle } from '../src/server.js';
import {
  imageForm,
  nextEvent,
  ok,
  registerUser,
  startTestServer,
  testConfig,
  type Client,
  type TestServer,
} from './helpers.js';

type U = Client & { userId: number };
const ROOT = resolve(import.meta.dirname, '../../..');

const json = (o: unknown) => Buffer.from(JSON.stringify(o));
const form = (zip: Buffer, name = 'pacote.zip') => {
  const f = new FormData();
  f.append('file', new Blob([new Uint8Array(zip)], { type: 'application/zip' }), name);
  return f;
};

function moduleFiles(id: string, extra: Record<string, unknown> = {}, code?: string): PackageFiles {
  return new Map([
    [
      'module.json',
      json({
        id,
        name: id,
        version: '1.0.0',
        apiVersion: '^1.0.0',
        minPlatformVersion: '0.8.0',
        license: 'MIT',
        authors: ['teste'],
        kinds: ['gm-tool'],
        capabilities: [{ id: 'chat:write', reason: 'responder' }],
        server: 'server.js',
        ...extra,
      }),
    ],
    [
      'server.js',
      Buffer.from(
        code ??
          `vtt.on('chat.message', async (e) => {
            if (e.text === '!pkg') await vtt.api('chat.send', { text: 'pong do pacote' });
          });`,
      ),
    ],
  ]);
}

const waitFor = async (fn: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('tempo esgotado');
    await new Promise((r) => setTimeout(r, 50));
  }
};

/** Critério do M8: instalar, atualizar e remover pacotes sem reiniciar, com catálogo. */
describe('pacotes', () => {
  let server: TestServer;
  let other: ServerHandle;
  let admin: U, gm: U;
  let gmS: Socket;
  let campaignId: number;
  let catalogDir: string;
  let catalogUrl: string;
  const catalogZip = zipPackage(moduleFiles('do-catalogo'));

  async function writeCatalog(sha = sha256(catalogZip)) {
    await writeFile(join(catalogDir, 'do-catalogo-1.0.0.zip'), catalogZip);
    await writeFile(
      join(catalogDir, 'index.json'),
      JSON.stringify({
        format: 1,
        name: 'Catálogo de teste',
        updatedAt: new Date().toISOString(),
        packages: [
          {
            kind: 'module',
            id: 'do-catalogo',
            name: 'Do catálogo',
            authors: ['teste'],
            license: 'MIT',
            versions: [
              {
                version: '1.0.0',
                url: 'do-catalogo-1.0.0.zip',
                sha256: sha,
                size: catalogZip.length,
                minPlatformVersion: '0.8.0',
                apiVersion: '^1.0.0',
                capabilities: ['chat:write'],
              },
              {
                version: '2.0.0',
                url: 'do-catalogo-2.0.0.zip',
                sha256: 'f'.repeat(64),
                size: 100,
                minPlatformVersion: '9.0.0',
              },
            ],
          },
        ],
      }),
    );
  }

  beforeAll(async () => {
    catalogDir = await mkdtemp(join(tmpdir(), 'vttrpg-catalog-'));
    catalogUrl = pathToFileURL(join(catalogDir, 'index.json')).toString();
    await writeCatalog();
    server = await startTestServer({ CATALOG_URLS: catalogUrl });
    // Outro processo no mesmo banco, Redis e armazenamento, com cache próprio.
    other = await createServer(
      await testConfig({
        CATALOG_URLS: catalogUrl,
        LOCAL_STORAGE_DIR: server.ctx.config.LOCAL_STORAGE_DIR,
      }),
    );
    admin = await registerUser(server.baseUrl, 'Admin');
    gm = await registerUser(server.baseUrl, 'Mestre');
    await server.ctx.db.update(users).set({ isAdmin: true }).where(eq(users.id, admin.userId));
    campaignId = (
      await gm.post('/campaigns', { theater: false, name: 'Pacotes', systemId: 'srd5' })
    ).body.campaign.id;
    gmS = await gm.socket();
    await ok(gmS, 'campaign:join', { campaignId });
  });

  afterAll(async () => {
    gmS?.disconnect();
    await other?.app.close();
    await server?.close();
  });

  it('só o administrador vê e mexe nos pacotes', async () => {
    expect((await gm.get('/admin/packages')).status).toBe(403);
    expect((await gm.raw('POST', '/admin/packages', form(Buffer.from('x')))).status).toBe(403);
    const list = await admin.get('/admin/packages');
    expect(list.status).toBe(200);
    const ids = list.body.packages.map((p: any) => `${p.kind}:${p.id}`);
    expect(ids).toEqual(expect.arrayContaining(['system:srd5', 'module:anunciar-turno']));
    expect(list.body.packages.find((p: any) => p.id === 'srd5').usedBy).toBe(1);
  });

  it('verifica um zip sem instalar', async () => {
    const res = await admin.raw(
      'POST',
      '/admin/packages/check',
      form(zipPackage(moduleFiles('so-ver'))),
    );
    const { report } = (await res.json()) as any;
    expect(report).toMatchObject({
      ok: true,
      kind: 'module',
      id: 'so-ver',
      capabilities: ['chat:write'],
    });
    expect(server.ctx.modules.get('so-ver')).toBeUndefined();
    const bad = await admin.raw('POST', '/admin/packages/check', form(Buffer.from('não é zip')));
    expect(((await bad.json()) as any).report.ok).toBe(false);
  });

  it('instala um módulo enviado, sem reiniciar, em todos os processos', async () => {
    const res = await admin.raw(
      'POST',
      '/admin/packages',
      form(zipPackage(moduleFiles('eco-pkg'))),
    );
    expect(res.status).toBe(201);
    expect(server.ctx.modules.usable('eco-pkg')).not.toBeNull();
    // O outro processo recarrega pelo Redis, baixando o zip do armazenamento.
    await waitFor(() => !!other.ctx.modules.usable('eco-pkg'));

    const list = await ok(gmS, 'module:list', {});
    expect(list.installed.find((m: any) => m.id === 'eco-pkg').status).toBe('ok');
    await ok(gmS, 'module:enable', { moduleId: 'eco-pkg', granted: ['chat:write'] });
    const pong = new Promise<void>((done) => {
      const onMsg = (p: any) => {
        if (p.message.text === 'pong do pacote') {
          gmS.off('chat:message', onMsg);
          done();
        }
      };
      gmS.on('chat:message', onMsg);
    });
    await ok(gmS, 'chat:send', { text: '!pkg' });
    await pong;
  });

  it('atualização incompatível não é aplicada', async () => {
    const res = await admin.raw(
      'POST',
      '/admin/packages',
      form(zipPackage(moduleFiles('eco-pkg', { version: '2.0.0', minPlatformVersion: '0.99.0' }))),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.details.status).toBe('incompatible');
    expect(server.ctx.modules.get('eco-pkg')!.manifest!.version).toBe('1.0.0');
  });

  it('remover módulo ativo pede confirmação', async () => {
    const changed = nextEvent(gmS, 'packages:changed');
    const first = await admin.del('/admin/packages/module/eco-pkg');
    expect(first.status).toBe(409);
    const forced = await admin.del('/admin/packages/module/eco-pkg?force=1');
    expect(forced.status).toBe(200);
    await changed;
    expect(server.ctx.modules.get('eco-pkg')).toBeUndefined();
    await waitFor(() => !other.ctx.modules.get('eco-pkg'));
  });

  it('sistema instalado sobrepõe o embutido; remover volta ao embutido', async () => {
    const files = await readPackageDir(join(ROOT, 'systems/srd5'));
    const m = JSON.parse(files.get('system.json')!.toString());
    files.set('system.json', json({ ...m, version: '0.1.5' }));
    const res = await admin.raw('POST', '/admin/packages', form(zipPackage(files)));
    expect(res.status).toBe(201);
    expect(server.ctx.systems.usable('srd5')!.version).toBe('0.1.5');
    const list = (await admin.get('/admin/packages')).body.packages;
    expect(list.find((p: any) => p.id === 'srd5')).toMatchObject({
      origin: 'installed',
      bundledVersion: '0.1.4',
    });
    const back = await admin.del('/admin/packages/system/srd5');
    expect(back.body).toEqual({ restored: true });
    expect(server.ctx.systems.usable('srd5')!.version).toBe('0.1.4');
    expect((await admin.del('/admin/packages/system/srd5')).status).toBe(400); // embutido
  });

  it('não remove sistema em uso sem versão embutida', async () => {
    const files = await readPackageDir(join(ROOT, 'systems/simple'));
    const m = JSON.parse(files.get('system.json')!.toString());
    files.set('system.json', json({ ...m, id: 'sistema-novo', name: 'Sistema novo' }));
    expect((await admin.raw('POST', '/admin/packages', form(zipPackage(files)))).status).toBe(201);
    const c = await gm.post('/campaigns', {
      theater: false,
      name: 'Nova',
      systemId: 'sistema-novo',
    });
    expect(c.status).toBe(201);
    const res = await admin.del('/admin/packages/system/sistema-novo');
    expect(res.status).toBe(409);
    expect(res.body.details.campaigns[0].name).toBe('Nova');
  });

  it('catálogo: lista com compatibilidade, instala e confere o sha256', async () => {
    const cat = (await admin.get('/admin/catalog')).body;
    expect(cat.errors).toEqual([]);
    const item = cat.items.find((i: any) => i.id === 'do-catalogo');
    expect(item.latestCompatible).toBe('1.0.0');
    expect(item.versions[0]).toMatchObject({ version: '2.0.0', compatible: false });

    const incompatible = await admin.post('/admin/packages', {
      catalogUrl,
      kind: 'module',
      id: 'do-catalogo',
      version: '2.0.0',
    });
    expect(incompatible.status).toBe(400);
    const notConfigured = await admin.post('/admin/packages', {
      catalogUrl: 'https://outro.example.com/index.json',
      kind: 'module',
      id: 'do-catalogo',
      version: '1.0.0',
    });
    expect(notConfigured.status).toBe(400);

    // Índice com sha256 errado: recusado antes de qualquer coisa.
    await writeCatalog('0'.repeat(64));
    await admin.get('/admin/catalog?refresh=1');
    const tampered = await admin.post('/admin/packages', {
      catalogUrl,
      kind: 'module',
      id: 'do-catalogo',
      version: '1.0.0',
    });
    expect(tampered.status).toBe(400);
    expect(tampered.body.message).toMatch(/sha256/);

    await writeCatalog();
    await admin.get('/admin/catalog?refresh=1');
    const installed = await admin.post('/admin/packages', {
      catalogUrl,
      kind: 'module',
      id: 'do-catalogo',
      version: '1.0.0',
    });
    expect(installed.status).toBe(201);
    const after = (await admin.get('/admin/catalog')).body.items.find(
      (i: any) => i.id === 'do-catalogo',
    );
    expect(after).toMatchObject({ installedVersion: '1.0.0', origin: 'installed' });
    const row = server.ctx.packages.installedRow('module', 'do-catalogo');
    expect(row?.source).toBe(catalogUrl);
  });

  it('compêndio vira pacote, que é instalado e importado em outra campanha', async () => {
    const { source } = await ok(gmS, 'compendium:create', { scope: 'campaign', name: 'Vilões' });
    const compendiumId = Number(source.split(':')[1]);
    const chief = await ok(gmS, 'actor:create', { name: 'Chefe Orc', type: 'npc' });
    await ok(gmS, 'sheet:update', { actorId: chief.id, changes: { ca: 16 } });
    // Com retrato: a imagem vai junto, em images/.
    const asset = await gm.request('POST', `/campaigns/${campaignId}/assets`, imageForm());
    const [me] = (await ok(gmS, 'actor:list')).filter((a: any) => a.id === chief.id);
    await ok(gmS, 'actor:update', {
      id: chief.id,
      version: me.version,
      patch: { imageAssetId: asset.body.asset.id },
    });
    await ok(gmS, 'entry:save', { compendiumId, actorId: chief.id });

    const input = { id: 'viloes', name: 'Vilões', license: 'CC0-1.0', authors: ['Mestre'] };
    // Quem não é mestre da campanha nem sabe que o compêndio existe.
    expect((await admin.post(`/compendiums/${compendiumId}/export-pack`, input)).status).toBe(404);
    const res = await gm.raw('POST', `/compendiums/${compendiumId}/export-pack`);
    expect(res.status).toBe(400); // sem corpo
    const exported = await fetch(`${server.baseUrl}/compendiums/${compendiumId}/export-pack`, {
      method: 'POST',
      headers: {
        cookie: gm.cookie,
        'content-type': 'application/json',
        origin: 'http://localhost:5180',
      },
      body: JSON.stringify(input),
    });
    expect(exported.status).toBe(200);
    expect(exported.headers.get('x-pack-entries')).toBe('1');
    const zip = Buffer.from(await exported.arrayBuffer());
    const files = await readPackageZip(zip);
    const image = `images/img-${asset.body.asset.id}.png`;
    expect([...files.keys()].sort()).toEqual([image, 'pack.json']);
    const manifest = JSON.parse(files.get('pack.json')!.toString());
    expect(manifest).toMatchObject({
      id: 'viloes',
      license: 'CC0-1.0',
      system: { id: 'srd5', version: '>=0.1.4 <1.0.0' },
    });
    expect(manifest.entries[0]).toMatchObject({ image: image.slice('images/'.length) });

    const up = await admin.raw('POST', '/admin/packages', form(zip, 'viloes-1.0.0.zip'));
    expect(up.status).toBe(201);
    const other = await gm.post('/campaigns', {
      theater: false,
      name: 'Outra mesa',
      systemId: 'srd5',
    });
    await ok(gmS, 'campaign:join', { campaignId: other.body.campaign.id });
    const sources = await ok<any[]>(gmS, 'compendium:list');
    expect(sources.map((s) => s.source)).toContain('pack:viloes');
    const entries = await ok(gmS, 'compendium:entries', { source: 'pack:viloes' });
    const key = entries.entries[0].key;
    expect(key).toMatch(/^chefe-orc-\d+$/);
    const imported = await ok(gmS, 'compendium:import', { source: 'pack:viloes', keys: [key] });
    expect(imported.actorIds).toHaveLength(1);
    const [copy] = (await ok(gmS, 'actor:list')).filter((a: any) => a.id === imported.actorIds[0]);
    expect(copy.imageUrl).toMatch(/^\/api\/assets\/\d+$/);
    await ok(gmS, 'campaign:join', { campaignId });
  });

  it('pacote embutido no repositório também é aceito como zip', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vttrpg-copia-'));
    await cp(join(ROOT, 'catalog/packages/lembrete-iniciativa'), join(dir, 'x'), {
      recursive: true,
    });
    const zip = zipPackage(await readPackageDir(join(dir, 'x')));
    expect(JSON.parse((await readFile(join(dir, 'x', 'module.json'))).toString()).id).toBe(
      'lembrete-iniciativa',
    );
    const res = await admin.raw('POST', '/admin/packages/check', form(zip));
    expect(((await res.json()) as any).report.ok).toBe(true);
  });
});
