import type { Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ack,
  nextEvent,
  ok,
  registerUser,
  startTestServer,
  type Client,
  type TestServer,
} from './helpers.js';

type U = Client & { userId: number };

/** Macros (RN-100..103) e automações do sistema (RN-104). */
describe('macros', () => {
  let server: TestServer;
  let gm: U, alice: U, bob: U;
  let gmS: Socket, aliceS: Socket, bobS: Socket;
  let campaignId: number, sceneId: number;
  let lyraId: number, lyraTok: number, goblinId: number, goblinTok: number;

  const values = async (actorId: number) =>
    (await ok(gmS, 'actor:get', { actorId })).values as Record<string, unknown>;
  const tokenValues = async (tokenId: number) =>
    (await ok(gmS, 'token:fetch', { sceneId, ids: [tokenId] }))[0];

  beforeAll(async () => {
    server = await startTestServer();
    gm = await registerUser(server.baseUrl, 'Mestre');
    alice = await registerUser(server.baseUrl, 'Alice');
    bob = await registerUser(server.baseUrl, 'Bob');
    campaignId = (await gm.post('/campaigns', { theater: false, name: 'Macros', systemId: 'srd5' }))
      .body.campaign.id;
    for (const u of [alice, bob]) {
      const code = (await gm.post(`/campaigns/${campaignId}/invites`, {})).body.invite.code;
      await u.post(`/invites/${code}/accept`);
    }
    [gmS, aliceS, bobS] = await Promise.all([gm.socket(), alice.socket(), bob.socket()]);
    for (const s of [gmS, aliceS, bobS]) await ok(s, 'campaign:join', { campaignId });
    sceneId = (await ok(gmS, 'scene:create', { name: 'Arena' })).id;
    const lyra = await ok(aliceS, 'actor:create', { name: 'Lyra' });
    lyraId = lyra.id;
    await ok(aliceS, 'sheet:update', {
      actorId: lyraId,
      changes: { 'pv.value': 10, 'pv.max': 10 },
    });
    lyraTok = (await ok(aliceS, 'token:create', { sceneId, actorId: lyraId, x: 0, y: 0 })).id;
    const goblin = await ok(gmS, 'actor:create', { name: 'Goblin', type: 'npc' });
    goblinId = goblin.id;
    await ok(gmS, 'sheet:update', {
      actorId: goblinId,
      changes: { 'pv_npc.value': 7, 'pv_npc.max': 7 },
    });
    goblinTok = (await ok(gmS, 'token:create', { sceneId, actorId: goblinId, x: 50, y: 0 })).id;
  });

  afterAll(async () => {
    for (const s of [gmS, aliceS, bobS]) s?.disconnect();
    await server?.close();
  });

  it('macro de passos do mestre: rola e aplica dano no token do contexto', async () => {
    const m = await ok(gmS, 'macro:create', {
      name: 'Ataque + dano',
      kind: 'steps',
      steps: [
        { type: 'roll', formula: '1d20 + 4', label: 'Ataque' },
        { type: 'damage', amount: '3' },
        { type: 'message', text: '{name} levou o golpe' },
      ],
    });
    const msg = nextEvent(aliceS, 'chat:message');
    const res = await ok(gmS, 'macro:run', { id: m.id, tokenId: goblinTok });
    expect(res.rolls).toHaveLength(1);
    expect(res.rolls[0].label).toBe('Ataque');
    expect((await msg).message.roll.total).toBe(res.rolls[0].total);
    // Token de criatura não vinculado: o dano fica no próprio token.
    expect((await tokenValues(goblinTok)).sheet.values['pv_npc.value']).toBe(4);
  });

  it('a macro nunca pode mais que quem executa (RN-103)', async () => {
    const m = await ok(aliceS, 'macro:create', {
      name: 'Cura própria',
      kind: 'steps',
      shared: true,
      steps: [{ type: 'modify', path: 'pv.value', op: 'sub', value: '2' }],
    });
    await ok(aliceS, 'macro:run', { id: m.id, actorId: lyraId });
    expect((await values(lyraId))['pv.value']).toBe(8);
    // Bob usa a macro compartilhada, mas não altera a ficha da Lyra.
    const res = await ack(bobS, 'macro:run', { id: m.id, actorId: lyraId });
    expect(res).toMatchObject({ ok: false });
    expect((res as any).message).toMatch(/^Macro parou/);
    expect((await values(lyraId))['pv.value']).toBe(8);
    // Nem dá dano no goblin do mestre.
    const dmg = await ok(aliceS, 'macro:create', {
      name: 'Dano',
      kind: 'steps',
      steps: [{ type: 'damage', amount: '1' }],
    });
    expect(await ack(aliceS, 'macro:run', { id: dmg.id, tokenId: goblinTok })).toMatchObject({
      ok: false,
    });
  });

  it('visibilidade e edição: dono e mestre editam; outros veem só as compartilhadas', async () => {
    const priv = await ok(aliceS, 'macro:create', {
      name: 'Segredo',
      kind: 'steps',
      steps: [{ type: 'roll', formula: '1d4' }],
    });
    const bobList = await ok(bobS, 'macro:list');
    expect(bobList.macros.map((m: any) => m.name)).toContain('Cura própria');
    expect(bobList.macros.map((m: any) => m.name)).not.toContain('Segredo');
    expect(await ack(bobS, 'macro:run', { id: priv.id })).toMatchObject({ ok: false });
    const shared = bobList.macros.find((m: any) => m.name === 'Cura própria');
    expect(shared.canEdit).toBe(false);
    expect(await ack(bobS, 'macro:delete', { id: shared.id })).toMatchObject({
      ok: false,
      error: 'forbidden',
    });
    const renamed = await ok(gmS, 'macro:update', {
      id: priv.id,
      version: priv.version,
      patch: { name: 'Segredo da Lyra' },
    });
    expect(renamed.name).toBe('Segredo da Lyra');
    expect(
      await ack(aliceS, 'macro:update', {
        id: priv.id,
        version: priv.version,
        patch: { icon: '🎲' },
      }),
    ).toMatchObject({ ok: false, error: 'conflict' });
    // Barra de atalhos por pessoa.
    await ok(aliceS, 'macro:slot', { slot: 2, macroId: priv.id });
    expect((await ok(aliceS, 'macro:list')).slots[2]).toBe(priv.id);
    expect((await ok(bobS, 'macro:list')).slots[2]).toBeNull();
    const gone = nextEvent(gmS, 'macros:changed');
    await ok(aliceS, 'macro:delete', { id: priv.id });
    expect(await gone).toEqual({ id: priv.id, deleted: true });
    expect((await ok(aliceS, 'macro:list')).slots[2]).toBeNull();
  });

  it('script: só o mestre, a não ser que a campanha permita', async () => {
    const script = `
      console.log('ctx', vtt.context.role, vtt.context.actorId);
      await vtt.api('chat.send', { text: 'olá do script' });
    `;
    expect(await ack(aliceS, 'macro:create', { name: 'S', kind: 'script', script })).toMatchObject({
      ok: false,
      error: 'forbidden',
    });
    expect(await ack(aliceS, 'macro:settings', { allowPlayerScripts: true })).toMatchObject({
      ok: false,
      error: 'forbidden',
    });
    await ok(gmS, 'macro:settings', { allowPlayerScripts: true });
    const m = await ok(aliceS, 'macro:create', { name: 'S', kind: 'script', script });
    const msg = nextEvent(bobS, 'chat:message');
    const res = await ok(aliceS, 'macro:run', { id: m.id, actorId: lyraId });
    expect(res.logs).toEqual([`ctx player ${lyraId}`]);
    expect((await msg).message).toMatchObject({ text: 'olá do script', authorId: alice.userId });
  });

  it('script de jogador não altera o que não é dele', async () => {
    const m = await ok(aliceS, 'macro:create', {
      name: 'Invasão',
      kind: 'script',
      script: `
        const g = await vtt.api('actors.get', { actorId: ${goblinId} });
        await vtt.api('actors.update', { id: g.id, version: g.version, patch: { name: 'Meu' } });
      `,
    });
    const res = await ack(aliceS, 'macro:run', { id: m.id });
    expect(res).toMatchObject({ ok: false, error: 'bad_request' });
    expect((await ok(gmS, 'actor:get', { actorId: goblinId })).name).toBe('Goblin');
  });

  it('script que trava é interrompido', async () => {
    const m = await ok(gmS, 'macro:create', {
      name: 'Laço',
      kind: 'script',
      script: 'while (true) {}',
    });
    const res = await ack(gmS, 'macro:run', { id: m.id });
    expect(res).toMatchObject({ ok: false, error: 'bad_request' });
    expect((res as any).message).toMatch(/Erro no script/);
    // E o servidor segue respondendo.
    expect((await ok(gmS, 'macro:list')).macros.length).toBeGreaterThan(0);
  });

  it('automação do srd5: quem está caído rola o teste contra a morte no seu turno', async () => {
    await ok(aliceS, 'sheet:update', { actorId: lyraId, changes: { 'pv.value': 0 } });
    const c = await ok(gmS, 'combat:add', { sceneId, tokenIds: [lyraTok, goblinTok] });
    const lyraC = c.combatants.find((x: any) => x.tokenId === lyraTok);
    const goblinC = c.combatants.find((x: any) => x.tokenId === goblinTok);
    await ok(gmS, 'combatant:update', { combatantId: lyraC.id, patch: { initiative: 3 } });
    await ok(gmS, 'combatant:update', { combatantId: goblinC.id, patch: { initiative: 15 } });
    const seen: any[] = [];
    const h = (m: any) => seen.push(m.message);
    aliceS.on('chat:message', h);
    const started = await ok(gmS, 'combat:start', { combatId: c.id });
    await new Promise((r) => setTimeout(r, 400));
    // Vez do goblin (vivo): nada.
    expect(seen.filter((m) => m.kind === 'roll')).toHaveLength(0);
    await ok(gmS, 'combat:turn', {
      combatId: c.id,
      direction: 'next',
      expectedRound: started.round,
      expectedActiveId: started.activeCombatantId,
    });
    await new Promise((r) => setTimeout(r, 600));
    aliceS.off('chat:message', h);
    const rolls = seen.filter((m) => m.kind === 'roll');
    expect(rolls).toHaveLength(1);
    expect(rolls[0].text).toMatch(/Teste contra a morte$/);
    expect(seen.some((m) => /Lyra está caído/.test(m.text ?? ''))).toBe(true);
  });
});
