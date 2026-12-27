import { cp, mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ack,
  nextEvent,
  noEvent,
  ok,
  registerUser,
  startTestServer,
  type Client,
  type TestServer,
} from './helpers.js';

type U = Client & { userId: number };

const REPO_MODULES = resolve(import.meta.dirname, '../../../modules');

function manifest(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: { 'pt-BR': id },
    version: '1.0.0',
    apiVersion: '^1.0.0',
    minPlatformVersion: '0.7.0',
    license: 'MIT',
    authors: ['teste'],
    kinds: ['gm-tool'],
    server: 'server.js',
    ...extra,
  };
}

async function writeModule(dir: string, id: string, m: object, code?: string) {
  await mkdir(join(dir, id), { recursive: true });
  await writeFile(join(dir, id, 'module.json'), JSON.stringify(m));
  if (code !== undefined) await writeFile(join(dir, id, 'server.js'), code);
}

const reason = { 'pt-BR': 'teste' };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Critério do M7: extensões instaladas sem mudar o núcleo, ativadas pelo
 * mestre com capacidades aprovadas, rodando isoladas e limitadas.
 */
describe('módulos', () => {
  let server: TestServer;
  let gm: U, alice: U;
  let gmS: Socket, aliceS: Socket;
  let campaignId: number, sceneId: number;
  let lyraId: number, lyraTok: number, hiddenTok: number;

  const enable = (id: string, granted: string[]) =>
    ok(gmS, 'module:enable', { moduleId: id, granted });
  const logs = (id: string) => ok<any[]>(gmS, 'module:logs', { moduleId: id });

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vttrpg-modules-'));
    for (const id of ['anunciar-turno', 'painel-criticos', 'tabelas-exemplo']) {
      await cp(join(REPO_MODULES, id), join(dir, id), { recursive: true });
    }
    // Só leitura de fichas: tenta escrever e não consegue.
    await writeModule(
      dir,
      'sem-escrita',
      manifest('sem-escrita', { capabilities: [{ id: 'actors:read', reason }] }),
      `vtt.on('chat.message', async (e) => {
        if (!e.text.startsWith('!vida')) return;
        const id = Number(e.text.split(' ')[1]);
        const actor = await vtt.api('actors.get', { actorId: id });
        console.log('leu', actor.name);
        await vtt.api('actors.update', { id, version: actor.version, patch: { name: 'Hackeado' } });
      });`,
    );
    await writeModule(
      dir,
      'contador',
      manifest('contador', { capabilities: [{ id: 'store', reason }] }),
      `vtt.on('chat.message', async () => {
        const n = (await vtt.store.get('n')) || 0;
        await vtt.store.set('n', n + 1);
      });`,
    );
    await writeModule(
      dir,
      'laco',
      manifest('laco'),
      `vtt.on('chat.message', (e) => { if (e.text === 'trava') while (true) {} });`,
    );
    await writeModule(
      dir,
      'eco',
      manifest('eco', { capabilities: [{ id: 'chat:write', reason }] }),
      `vtt.on('chat.message', async (e) => {
        if (e.text.startsWith('eco')) await vtt.api('chat.send', { text: 'eco ' + e.text });
      });`,
    );
    await writeModule(
      dir,
      'depende',
      manifest('depende', { dependencies: [{ id: 'contador', version: '^1.0.0' }] }),
      ``,
    );
    await writeModule(dir, 'quebrado', { id: 'quebrado', name: 'x' });
    await writeModule(
      dir,
      'futuro',
      manifest('futuro', { apiVersion: '^2.0.0' }),
      `vtt.on('chat.message', () => {});`,
    );

    server = await startTestServer({ MODULES_DIR: dir });
    gm = await registerUser(server.baseUrl, 'Mestre');
    alice = await registerUser(server.baseUrl, 'Alice');
    campaignId = (
      await gm.post('/campaigns', { theater: false, name: 'Módulos', systemId: 'srd5' })
    ).body.campaign.id;
    const code = (await gm.post(`/campaigns/${campaignId}/invites`, {})).body.invite.code;
    await alice.post(`/invites/${code}/accept`);
    [gmS, aliceS] = await Promise.all([gm.socket(), alice.socket()]);
    for (const s of [gmS, aliceS]) await ok(s, 'campaign:join', { campaignId });
    sceneId = (await ok(gmS, 'scene:create', { name: 'Arena' })).id;
    const lyra = await ok(aliceS, 'actor:create', { name: 'Lyra' });
    lyraId = lyra.id;
    lyraTok = (await ok(aliceS, 'token:create', { sceneId, actorId: lyraId, x: 0, y: 0 })).id;
    const goblin = await ok(gmS, 'actor:create', { name: 'Goblin', type: 'npc' });
    hiddenTok = (
      await ok(gmS, 'token:create', { sceneId, actorId: goblin.id, x: 50, y: 0, layer: 'gm' })
    ).id;
  });

  afterAll(async () => {
    for (const s of [gmS, aliceS]) s?.disconnect();
    await server?.close();
  });

  it('lista os instalados com o estado e o motivo', async () => {
    const res = await gm.get('/modules');
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.map((m: any) => [m.id, m]));
    expect(byId['anunciar-turno'].status).toBe('ok');
    expect(byId['tabelas-exemplo'].kinds).toEqual(['content']);
    expect(byId.quebrado.status).toBe('invalid');
    expect(byId.futuro.status).toBe('incompatible');
    expect((await new (alice.constructor as any)(server.baseUrl).get('/modules')).status).toBe(401);
  });

  it('só o mestre ativa, e precisa aprovar exatamente as capacidades pedidas', async () => {
    expect((await ok(aliceS, 'module:list')).installed).toEqual([]);
    expect(
      await ack(aliceS, 'module:enable', { moduleId: 'contador', granted: ['store'] }),
    ).toMatchObject({ ok: false, error: 'forbidden' });
    expect(
      await ack(gmS, 'module:enable', { moduleId: 'anunciar-turno', granted: ['chat:write'] }),
    ).toMatchObject({ ok: false, error: 'bad_request' });
    expect(await ack(gmS, 'module:enable', { moduleId: 'futuro', granted: [] })).toMatchObject({
      ok: false,
    });
    // Dependência ainda inativa.
    expect(await ack(gmS, 'module:enable', { moduleId: 'depende', granted: [] })).toMatchObject({
      ok: false,
      error: 'bad_request',
    });

    const changed = nextEvent(aliceS, 'modules:changed');
    const list = await enable('anunciar-turno', ['chat:write', 'net']);
    expect(await changed).toEqual({ moduleId: 'anunciar-turno' });
    expect(list.active.map((a: any) => a.id)).toEqual(['anunciar-turno']);
    expect((await ok(aliceS, 'module:list')).active.map((a: any) => a.id)).toEqual([
      'anunciar-turno',
    ]);
  });

  it('anuncia o turno no chat, mas não o de quem está oculto', async () => {
    await ok(gmS, 'combat:add', { sceneId, tokenIds: [lyraTok, hiddenTok] });
    const state = await ok(gmS, 'combat:get', { sceneId });
    // Lyra primeiro.
    const lyraC = state.combatants.find((c: any) => c.tokenId === lyraTok);
    const hiddenC = state.combatants.find((c: any) => c.tokenId === hiddenTok);
    await ok(gmS, 'combatant:update', { combatantId: lyraC.id, patch: { initiative: 20 } });
    await ok(gmS, 'combatant:update', { combatantId: hiddenC.id, patch: { initiative: 5 } });

    const msg = nextEvent(aliceS, 'chat:message');
    const c = await ok(gmS, 'combat:start', { combatId: state.id });
    expect((await msg).message.text).toBe('É a vez de Lyra (rodada 1).');

    const quiet = noEvent(aliceS, 'chat:message', 600);
    await ok(gmS, 'combat:turn', {
      combatId: state.id,
      direction: 'next',
      expectedRound: c.round,
      expectedActiveId: c.activeCombatantId,
    });
    await quiet;
    await ok(gmS, 'combat:end', { combatId: state.id });
  });

  it('o módulo só faz o que as capacidades aprovadas permitem', async () => {
    await enable('sem-escrita', ['actors:read']);
    await ok(gmS, 'chat:send', { text: `!vida ${lyraId}` });
    await wait(500);
    const actor = await ok(gmS, 'actor:get', { actorId: lyraId });
    expect(actor.name).toBe('Lyra');
    const lines = (await logs('sem-escrita')).map((l) => l.message);
    expect(lines.some((m) => m.includes('leu Lyra'))).toBe(true);
    expect(lines.some((m) => m.includes("capacidade 'actors:write'"))).toBe(true);
    expect(await ack(aliceS, 'module:logs', { moduleId: 'sem-escrita' })).toMatchObject({
      ok: false,
    });
  });

  it('guarda dados por campanha e avisa a mesa', async () => {
    await enable('contador', ['store']);
    const stored = nextEvent(aliceS, 'module:store');
    await ok(aliceS, 'chat:send', { text: 'oi' });
    expect(await stored).toEqual({ moduleId: 'contador', key: 'n' });
    await ok(aliceS, 'chat:send', { text: 'oi de novo' });
    await wait(300);
    expect(await ok(aliceS, 'module:storeGet', { moduleId: 'contador', key: 'n' })).toEqual({
      value: 2,
    });
    // Jogador lê, não grava.
    expect(
      await ack(aliceS, 'module:storeSet', { moduleId: 'contador', key: 'n', value: 99 }),
    ).toMatchObject({ ok: false, error: 'forbidden' });
    // Sem a capacidade `store`, nem leitura.
    expect(
      await ack(aliceS, 'module:storeGet', { moduleId: 'anunciar-turno', key: 'n' }),
    ).toMatchObject({ ok: false });
    // Dependência ativa: agora dá para ativar o dependente, e não dá para desativar a base.
    await enable('depende', []);
    expect(await ack(gmS, 'module:disable', { moduleId: 'contador' })).toMatchObject({
      ok: false,
    });
    await ok(gmS, 'module:disable', { moduleId: 'depende' });
  });

  it('uma versão nova que pede mais capacidades fica parada até nova aprovação', async () => {
    const mod = server.ctx.modules.get('contador')!;
    const before = mod.manifest!.capabilities;
    mod.manifest!.capabilities = [...before, { id: 'chat:write', reason }];
    try {
      const row = (await ok(gmS, 'module:list')).campaign.find(
        (r: any) => r.moduleId === 'contador',
      );
      expect(row.paused).toMatch(/chat:write/);
      expect((await ok(aliceS, 'module:list')).active.map((a: any) => a.id)).not.toContain(
        'contador',
      );
      await enable('contador', ['store', 'chat:write']);
      const again = (await ok(gmS, 'module:list')).campaign.find(
        (r: any) => r.moduleId === 'contador',
      );
      expect(again.paused).toBeNull();
    } finally {
      mod.manifest!.capabilities = before;
    }
    await enable('contador', ['store']);
  });

  it('eventos encadeados param na profundidade máxima', async () => {
    await enable('eco', ['chat:write']);
    const seen: string[] = [];
    const onMsg = (m: any) => seen.push(m.message.text);
    aliceS.on('chat:message', onMsg);
    await ok(aliceS, 'chat:send', { text: 'eco!' });
    await wait(1500);
    aliceS.off('chat:message', onMsg);
    expect(seen).toEqual(['eco!', 'eco eco!', 'eco eco eco!', 'eco eco eco eco!']);
    await ok(gmS, 'module:disable', { moduleId: 'eco' });
  });

  it('código que trava é interrompido e, após 5 falhas seguidas, o módulo pausa', async () => {
    await enable('laco', []);
    const paused = new Promise<void>((resolve) => {
      const h = (e: any) => {
        if (e.moduleId === 'laco') {
          gmS.off('modules:changed', h);
          resolve();
        }
      };
      gmS.on('modules:changed', h);
    });
    for (let i = 0; i < 5; i++) await ok(gmS, 'chat:send', { text: 'trava' });
    await paused;
    const row = (await ok(gmS, 'module:list')).campaign.find((r: any) => r.moduleId === 'laco');
    expect(row.paused).toMatch(/5 falhas seguidas/);
    expect((await logs('laco'))[0].message).toMatch(/CPU|tempo/i);
    // Reaprovar volta a rodar (o motivo some).
    await enable('laco', []);
    const ok2 = (await ok(gmS, 'module:list')).campaign.find((r: any) => r.moduleId === 'laco');
    expect(ok2.paused).toBeNull();
    await ok(gmS, 'module:disable', { moduleId: 'laco' });
  });

  it('configurações validadas e entregues ao código', async () => {
    expect(
      await ack(gmS, 'module:settings', {
        moduleId: 'anunciar-turno',
        settings: { webhook: 'não é url' },
      }),
    ).toMatchObject({ ok: false });
    const res = await ok(gmS, 'module:settings', {
      moduleId: 'anunciar-turno',
      settings: { mensagem: 'Vez de {nome}!' },
    });
    expect(res.settings.mensagem).toBe('Vez de {nome}!');
  });

  it('serve os arquivos dos painéis isolados, nunca o código de servidor', async () => {
    const page = await fetch(`${server.baseUrl}/modules/painel-criticos/files/ui/placar.html`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toMatch(/^sandbox allow-scripts/);
    expect(page.headers.get('content-security-policy')).toContain("connect-src 'none'");
    // O SDK é injetado por caminho relativo (vale atrás do /api do proxy).
    expect(await page.text()).toContain('<script src="../../../../sdk/vtt-client.js"></script>');
    for (const path of ['server.js', 'module.json', 'ui/../server.js', 'ui/nada.html']) {
      const r = await fetch(`${server.baseUrl}/modules/painel-criticos/files/${path}`);
      expect(r.status).toBe(404);
    }
    const sdk = await fetch(`${server.baseUrl}/sdk/vtt-client.js`);
    expect(sdk.status).toBe(200);
    expect(await sdk.text()).toContain('vtt:call');
  });

  it('um módulo de conteúdo só aparece no compêndio quando ativo', async () => {
    const has = async () =>
      (await ok<any[]>(gmS, 'compendium:list')).some((s) => s.source === 'pack:tabelas-exemplo');
    expect(await has()).toBe(false);
    await enable('tabelas-exemplo', []);
    expect(await has()).toBe(true);
    await ok(gmS, 'module:disable', { moduleId: 'tabelas-exemplo' });
    expect(await has()).toBe(false);
  });
});
