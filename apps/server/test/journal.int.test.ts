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

/** M6: diário (RN-090..094). */
describe('diário', () => {
  let server: TestServer;
  let gm: U, alice: U, bob: U, olga: U;
  let gmS: Socket, aliceS: Socket, bobS: Socket, olgaS: Socket;
  let campaignId: number;
  let goblinId: number;

  beforeAll(async () => {
    server = await startTestServer();
    gm = await registerUser(server.baseUrl, 'Mestre');
    alice = await registerUser(server.baseUrl, 'Alice');
    bob = await registerUser(server.baseUrl, 'Bob');
    olga = await registerUser(server.baseUrl, 'Olga');
    campaignId = (await gm.post('/campaigns', { theater: false, name: 'Diário', systemId: 'srd5' }))
      .body.campaign.id;
    for (const [u, role] of [
      [alice, 'player'],
      [bob, 'player'],
      [olga, 'observer'],
    ] as const) {
      const code = (await gm.post(`/campaigns/${campaignId}/invites`, { role })).body.invite.code;
      await u.post(`/invites/${code}/accept`);
    }
    [gmS, aliceS, bobS, olgaS] = await Promise.all([
      gm.socket(),
      alice.socket(),
      bob.socket(),
      olga.socket(),
    ]);
    for (const s of [gmS, aliceS, bobS, olgaS]) await ok(s, 'campaign:join', { campaignId });
    goblinId = (await ok(gmS, 'actor:create', { name: 'Goblin', type: 'npc' })).id;
  });
  afterAll(async () => {
    for (const s of [gmS, aliceS, bobS, olgaS]) s?.disconnect();
    await server?.close();
  });

  it('documento do mestre nunca chega aos jogadores (RN-091)', async () => {
    const quiet = noEvent(aliceS, 'document:changed');
    const doc = await ok(gmS, 'document:create', { title: 'Plano secreto', content: 'Emboscada' });
    await quiet;
    expect(doc.visibility).toBe('gm');
    expect((await ok<any[]>(aliceS, 'document:list')).some((d) => d.id === doc.id)).toBe(false);
    expect((await ack(aliceS, 'document:get', { id: doc.id })).ok).toBe(false);
    expect((await ok<any[]>(gmS, 'document:list')).some((d) => d.id === doc.id)).toBe(true);
  });

  it('compartilhar com uma pessoa avisa só ela; tirar o acesso remove', async () => {
    const doc = await ok(gmS, 'document:create', { title: 'Carta', content: 'Para Alice' });
    const toAlice = nextEvent(aliceS, 'document:changed');
    const notBob = noEvent(bobS, 'document:changed');
    const shared = await ok(gmS, 'document:update', {
      id: doc.id,
      version: doc.version,
      patch: { visibility: 'users', sharedWith: [alice.userId] },
    });
    expect((await toAlice).document).toMatchObject({ id: doc.id, title: 'Carta' });
    await notBob;
    expect((await ok(aliceS, 'document:get', { id: doc.id })).content).toBe('Para Alice');
    expect((await ack(bobS, 'document:get', { id: doc.id })).ok).toBe(false);
    // Jogador não vê com quem está compartilhado.
    expect((await ok(aliceS, 'document:get', { id: doc.id })).sharedWith).toBeNull();

    const removed = nextEvent(aliceS, 'document:removed');
    await ok(gmS, 'document:update', {
      id: doc.id,
      version: shared.version,
      patch: { visibility: 'gm' },
    });
    expect((await removed).id).toBe(doc.id);
  });

  it('links vtt: alimentam as notas associadas (RN-092)', async () => {
    const doc = await ok(gmS, 'document:create', {
      title: 'Covil',
      visibility: 'all',
      content: `O [Goblin](vtt:actor/${goblinId}) guarda a entrada.`,
    });
    const gmNotes = await ok<any[]>(gmS, 'document:notes', { type: 'actor', id: goblinId });
    expect(gmNotes.map((n) => n.id)).toContain(doc.id);
    const secret = await ok(gmS, 'document:create', {
      title: 'Fraqueza',
      content: `[Goblin](vtt:actor/${goblinId}) teme fogo`,
    });
    const aliceNotes = await ok<any[]>(aliceS, 'document:notes', { type: 'actor', id: goblinId });
    expect(aliceNotes.map((n) => n.id)).toContain(doc.id);
    expect(aliceNotes.map((n) => n.id)).not.toContain(secret.id);
    // Tirar o link tira a associação.
    await ok(gmS, 'document:update', {
      id: doc.id,
      version: doc.version,
      patch: { content: 'Sem link agora.' },
    });
    const later = await ok<any[]>(gmS, 'document:notes', { type: 'actor', id: goblinId });
    expect(later.map((n) => n.id)).not.toContain(doc.id);
  });

  it('jogador escreve as próprias notas; observador não; ninguém edita o do outro', async () => {
    const mine = await ok(aliceS, 'document:create', {
      title: 'Minhas suspeitas',
      content: 'O taverneiro mente.',
    });
    expect(mine).toMatchObject({ ownerId: alice.userId, canEdit: true, visibility: 'gm' });
    // "gm" de jogador = só ela e o mestre.
    expect((await ok<any[]>(gmS, 'document:list')).some((d) => d.id === mine.id)).toBe(true);
    expect((await ack(bobS, 'document:get', { id: mine.id })).ok).toBe(false);

    const pub = await ok(gmS, 'document:create', { title: 'Mural', visibility: 'all' });
    const denied = await ack(aliceS, 'document:update', {
      id: pub.id,
      version: pub.version,
      patch: { content: 'pichação' },
    });
    expect(denied.ok).toBe(false);
    expect((await ack(olgaS, 'document:create', { title: 'Oi' })).ok).toBe(false);
    // O mestre pode editar a nota da jogadora.
    await ok(gmS, 'document:update', {
      id: mine.id,
      version: mine.version,
      patch: { content: 'O taverneiro mente. (confirmado)' },
    });
  });

  it('conflito de versão devolve o estado atual', async () => {
    const doc = await ok(gmS, 'document:create', { title: 'Rascunho' });
    await ok(gmS, 'document:update', { id: doc.id, version: doc.version, patch: { content: 'a' } });
    const stale = await ack(gmS, 'document:update', {
      id: doc.id,
      version: doc.version,
      patch: { content: 'b' },
    });
    expect(stale.ok).toBe(false);
    expect((stale as any).error).toBe('conflict');
    expect((stale as any).current.content).toBe('a');
  });

  it('histórico agrupa gravações próximas e restaura uma versão (RN-093)', async () => {
    const doc = await ok(aliceS, 'document:create', { title: 'Lore', content: 'v1' });
    const d2 = await ok(aliceS, 'document:update', {
      id: doc.id,
      version: doc.version,
      patch: { content: 'v1 editada' },
    });
    // Mesma pessoa em menos de 10 minutos: a versão é atualizada, não duplicada.
    let versions = await ok<any[]>(aliceS, 'document:versions', { id: doc.id });
    expect(versions).toHaveLength(1);
    // Outra pessoa (o mestre) cria uma versão nova.
    const d3 = await ok(gmS, 'document:update', {
      id: doc.id,
      version: d2.version,
      patch: { content: 'v2 do mestre' },
    });
    versions = await ok<any[]>(aliceS, 'document:versions', { id: doc.id });
    expect(versions.map((v) => v.n)).toEqual([2, 1]);
    const v1 = await ok(aliceS, 'document:version', { id: doc.id, versionId: versions[1].id });
    expect(v1.content).toBe('v1 editada');

    const restored = await ok(aliceS, 'document:restore', {
      id: doc.id,
      versionId: versions[1].id,
      version: d3.version,
    });
    expect(restored.content).toBe('v1 editada');
    versions = await ok<any[]>(aliceS, 'document:versions', { id: doc.id });
    expect(versions[0].n).toBe(3);
  });

  it('registro de sessão guarda data, participantes e pendências (RN-094)', async () => {
    const doc = await ok(gmS, 'document:create', {
      kind: 'session',
      title: 'Sessão 1',
      visibility: 'all',
      content: 'O grupo chegou à vila.',
      session: {
        date: '2026-12-20',
        participants: ['Alice', 'Bob'],
        events: 'Luta na ponte',
        rewards: '50 PO',
        pending: 'Quem enviou a carta?',
      },
    });
    const forBob = await ok(bobS, 'document:get', { id: doc.id });
    expect(forBob.session).toMatchObject({ date: '2026-12-20', participants: ['Alice', 'Bob'] });
    const bad = await ack(gmS, 'document:create', {
      kind: 'session',
      title: 'X',
      session: { date: '20/12/2026' },
    });
    expect(bad.ok).toBe(false);
  });

  it('apagar avisa quem via', async () => {
    const doc = await ok(gmS, 'document:create', { title: 'Temporário', visibility: 'all' });
    const gone = nextEvent(bobS, 'document:removed');
    await ok(gmS, 'document:delete', { id: doc.id });
    expect((await gone).id).toBe(doc.id);
  });
});
