import type { Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  nextEvent,
  registerUser,
  startTestServer,
  type Client,
  type TestServer,
} from './helpers.js';

type U = Client & { userId: number };

/**
 * M4: paredes, portas, luzes, visão e andares. O servidor só manda a cada um
 * os tokens que ele enxerga (RN-073) e barra movimento através de paredes
 * (RN-076).
 *
 * Grade de 100 px. Sala 0..500 com porta na parede direita (x = 500, y 200..300).
 * Alice dentro da sala; Bob do lado de fora, em frente à porta.
 */
describe('visão e luz', () => {
  let server: TestServer;
  let gm: U, alice: U, bob: U;
  let gmS: Socket, aliceS: Socket, bobS: Socket;
  let campaignId: number;
  let sceneId: number;
  let floorId: number;
  let doorId: number;
  const tk: Record<'a' | 'b' | 'goblin' | 'orc', number> = { a: 0, b: 0, goblin: 0, orc: 0 };

  const ack = async <T = any>(s: Socket, event: string, payload: unknown = {}) =>
    (await s.timeout(5000).emitWithAck(event, payload)) as
      { ok: true; data: T } | { ok: false; error: string; message: string; current?: any };
  const ok = async <T = any>(s: Socket, event: string, payload: unknown = {}): Promise<T> => {
    const res = await ack<T>(s, event, payload);
    if (!res.ok) throw new Error(`${event} falhou: ${res.error} ${res.message}`);
    return res.data;
  };
  const sceneState = (s: Socket) => ok(s, 'scene:get', { sceneId });
  const seen = async (s: Socket) => (await sceneState(s)).tokens.map((t: any) => t.id).sort();
  const ids = (...keys: (keyof typeof tk)[]) => keys.map((k) => tk[k]).sort();
  const version = async (id: number) =>
    (await sceneState(gmS)).tokens.find((t: any) => t.id === id).version;
  const sceneVersion = async () => (await sceneState(gmS)).scene.version;
  const patchScene = async (patch: Record<string, unknown>) =>
    ok(gmS, 'scene:update', { id: sceneId, version: await sceneVersion(), patch });
  const moveToken = async (s: Socket, id: number, x: number, y: number) =>
    ack(s, 'token:update', { id, version: await version(id), patch: { x, y } });
  /** Espera a primeira lista `tokens:visible` que satisfaz a condição (outros sockets podem atrasar). */
  const visibleWhere = (s: Socket, pred: (ids: number[]) => boolean, timeoutMs = 3000) =>
    new Promise<number[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        s.off('tokens:visible', on);
        reject(new Error('timeout esperando tokens:visible'));
      }, timeoutMs);
      const on = (p: { ids: number[] }) => {
        if (!pred(p.ids)) return;
        clearTimeout(timer);
        s.off('tokens:visible', on);
        resolve(p.ids);
      };
      s.on('tokens:visible', on);
    });
  const setDoor = (s: Socket, state: string) => ack(s, 'door:toggle', { wallId: doorId, state });

  beforeAll(async () => {
    server = await startTestServer();
    gm = await registerUser(server.baseUrl, 'Mestre');
    alice = await registerUser(server.baseUrl, 'Alice');
    bob = await registerUser(server.baseUrl, 'Bob');
    campaignId = (await gm.post('/campaigns', { theater: false, name: 'Masmorra' })).body.campaign
      .id;
    const code = (await gm.post(`/campaigns/${campaignId}/invites`, {})).body.invite.code;
    await alice.post(`/invites/${code}/accept`);
    await bob.post(`/invites/${code}/accept`);
    [gmS, aliceS, bobS] = await Promise.all([gm.socket(), alice.socket(), bob.socket()]);
    for (const s of [gmS, aliceS, bobS]) await ok(s, 'campaign:join', { campaignId });
    const scene = await ok(gmS, 'scene:create', {
      name: 'Sala',
      width: 1000,
      height: 600,
      gridSize: 100,
    });
    sceneId = scene.id;
    floorId = scene.floors[0].id;

    const seg = (x1: number, y1: number, x2: number, y2: number, extra = {}) => ({
      x1,
      y1,
      x2,
      y2,
      ...extra,
    });
    const created = await ok(gmS, 'wall:create', {
      sceneId,
      floorId,
      walls: [
        seg(0, 0, 500, 0),
        seg(0, 500, 500, 500),
        seg(0, 0, 0, 500),
        seg(500, 0, 500, 200),
        seg(500, 300, 500, 500),
        seg(500, 200, 500, 300, { door: 'door' }),
      ],
    });
    doorId = created.find((w: any) => w.door === 'door').id;

    const token = (name: string, x: number, y: number, extra = {}) =>
      ok(gmS, 'token:create', { sceneId, name, x, y, ...extra });
    const vision = { enabled: true, range: null };
    tk.a = (await token('A', 200, 200, { controlledBy: [alice.userId], vision })).id;
    tk.b = (await token('B', 700, 200, { controlledBy: [bob.userId], vision })).id;
    tk.goblin = (await token('Goblin', 400, 400)).id;
    tk.orc = (await token('Orc', 700, 400)).id;
  });

  afterAll(async () => {
    for (const s of [gmS, aliceS, bobS]) s?.disconnect();
    await server?.close();
  });

  it('cena nova tem um andar; sem visão todos veem tudo', async () => {
    const state = await sceneState(aliceS);
    expect(state.scene.floors).toHaveLength(1);
    expect(state.scene.vision).toEqual({ enabled: false, ambient: 'bright', exploration: false });
    expect(state.walls).toHaveLength(6);
    expect(state.tokens.every((t: any) => t.floorId === floorId)).toBe(true);
    expect(await seen(aliceS)).toEqual(ids('a', 'b', 'goblin', 'orc'));
  });

  it('com visão ligada, cada um só recebe o que enxerga', async () => {
    const aliceList = visibleWhere(aliceS, (l) => l.length === 2);
    await patchScene({ vision: { enabled: true, ambient: 'bright', exploration: false } });
    expect((await aliceList).sort()).toEqual(ids('a', 'goblin'));
    expect(await seen(aliceS)).toEqual(ids('a', 'goblin'));
    expect(await seen(bobS)).toEqual(ids('b', 'orc'));
    expect(await seen(gmS)).toEqual(ids('a', 'b', 'goblin', 'orc'));
    // Nem pedindo pelo id.
    expect(await ok(aliceS, 'token:fetch', { sceneId, ids: [tk.orc] })).toEqual([]);
  });

  it('o movimento de um token escondido não chega a quem não o vê', async () => {
    const aliceGets = visibleWhere(aliceS, () => true);
    let leaked = false;
    const spy = (p: any) => (leaked ||= p.token.id === tk.orc);
    aliceS.on('token:updated', spy);
    expect(await moveToken(gmS, tk.orc, 800, 400)).toMatchObject({ ok: true });
    expect(await aliceGets).not.toContain(tk.orc);
    aliceS.off('token:updated', spy);
    expect(leaked).toBe(false);
  });

  it('parede bloqueia o jogador; o mestre passa', async () => {
    const res = await moveToken(aliceS, tk.a, 700, 200);
    expect(res).toMatchObject({ ok: false, error: 'blocked' });
    expect((res as any).current).toMatchObject({ x: 200, y: 200 });
    expect(await moveToken(aliceS, tk.a, 300, 200)).toMatchObject({ ok: true });
    expect(await moveToken(aliceS, tk.a, 200, 200)).toMatchObject({ ok: true });
    expect(await moveToken(gmS, tk.goblin, 700, 300)).toMatchObject({ ok: true });
    expect(await moveToken(gmS, tk.goblin, 400, 400)).toMatchObject({ ok: true });
  });

  it('abrir a porta revela o outro lado e libera a passagem', async () => {
    const aliceGets = visibleWhere(aliceS, (l) => l.includes(tk.b));
    const wallEvent = nextEvent(bobS, 'wall:upserted');
    expect(await setDoor(aliceS, 'open')).toMatchObject({ ok: true, data: { doorState: 'open' } });
    expect((await wallEvent).walls[0]).toMatchObject({ id: doorId, doorState: 'open' });
    const list = await aliceGets;
    expect(list).toContain(tk.b);
    // O orc está fora do ângulo da porta.
    expect(list).not.toContain(tk.orc);
    const fetched = await ok(aliceS, 'token:fetch', { sceneId, ids: [tk.b] });
    expect(fetched.map((t: any) => t.name)).toEqual(['B']);
    expect(await seen(bobS)).toContain(tk.a);
    expect(await moveToken(aliceS, tk.a, 600, 200)).toMatchObject({ ok: true });
    expect(await moveToken(aliceS, tk.a, 200, 200)).toMatchObject({ ok: true });
  });

  it('porta trancada: só o mestre mexe', async () => {
    expect(await setDoor(aliceS, 'locked')).toMatchObject({ ok: false, error: 'forbidden' });
    expect(await setDoor(gmS, 'locked')).toMatchObject({ ok: true });
    expect(await setDoor(aliceS, 'open')).toMatchObject({ ok: false, error: 'door_locked' });
    expect(await seen(aliceS)).toEqual(ids('a', 'goblin'));
  });

  it('porta secreta aparece como parede para jogadores', async () => {
    const wall = (await sceneState(gmS)).walls.find((w: any) => w.id === doorId);
    await ok(gmS, 'wall:update', {
      id: doorId,
      version: wall.version,
      patch: { door: 'secret', doorState: 'closed' },
    });
    const forAlice = (await sceneState(aliceS)).walls.find((w: any) => w.id === doorId);
    expect(forAlice).toMatchObject({ door: 'none', doorState: 'closed' });
    expect(await setDoor(aliceS, 'open')).toMatchObject({ ok: false, error: 'forbidden' });
    const back = (await sceneState(gmS)).walls.find((w: any) => w.id === doorId);
    expect(back.door).toBe('secret');
    await ok(gmS, 'wall:update', {
      id: doorId,
      version: back.version,
      patch: { door: 'door', doorState: 'closed' },
    });
  });

  it('no escuro, só luz ou visão no escuro revelam', async () => {
    await patchScene({ vision: { enabled: true, ambient: 'dark', exploration: false } });
    expect(await seen(aliceS)).toEqual(ids('a'));

    const light = await ok(gmS, 'light:create', {
      sceneId,
      floorId,
      x: 450,
      y: 450,
      bright: 1.5,
      dim: 3,
    });
    expect(await seen(aliceS)).toEqual(ids('a', 'goblin'));
    // Luz desligada some para jogadores.
    const off = nextEvent(aliceS, 'light:deleted');
    await ok(gmS, 'light:update', {
      id: light.id,
      version: light.version,
      patch: { enabled: false },
    });
    expect((await off).ids).toEqual([light.id]);
    expect((await sceneState(aliceS)).lights).toEqual([]);
    expect(await seen(aliceS)).toEqual(ids('a'));
    await ok(gmS, 'light:delete', { lightId: light.id });

    // Visão no escuro: o goblin está a ~2,8 células do centro de A.
    const setRange = async (range: number) =>
      ok(gmS, 'token:update', {
        id: tk.a,
        version: await version(tk.a),
        patch: { vision: { enabled: true, range } },
      });
    await setRange(1.5);
    expect(await seen(aliceS)).toEqual(ids('a'));
    await setRange(4.5);
    expect(await seen(aliceS)).toEqual(ids('a', 'goblin'));
    // A tocha de um token também ilumina.
    await setRange(0);
    expect(await seen(aliceS)).toEqual(ids('a'));
    await ok(gmS, 'token:update', {
      id: tk.goblin,
      version: await version(tk.goblin),
      patch: { light: { bright: 1, dim: 2, color: '#ff8800', alpha: 0.3 } },
    });
    expect(await seen(aliceS)).toEqual(ids('a', 'goblin'));
    await patchScene({ vision: { enabled: true, ambient: 'bright', exploration: false } });
  });

  it('névoa manual também esconde tokens', async () => {
    await patchScene({ vision: { enabled: false, ambient: 'bright', exploration: false } });
    await ok(gmS, 'fog:set', { sceneId, enabled: true, reset: 'covered' });
    expect(await seen(bobS)).toEqual(ids('b'));
    const bobGets = visibleWhere(bobS, (l) => l.length === 4);
    await ok(gmS, 'fog:apply', { sceneId, op: { t: 'reveal', x: 0, y: 0, w: 1000, h: 600 } });
    expect((await bobGets).sort()).toEqual(ids('a', 'b', 'goblin', 'orc'));
    await ok(gmS, 'fog:set', { sceneId, enabled: false });
  });

  it('andares não se enxergam', async () => {
    await patchScene({ vision: { enabled: true, ambient: 'bright', exploration: false } });
    const upstairs = await ok(gmS, 'floor:create', { sceneId, name: 'Primeiro andar' });
    expect((await sceneState(aliceS)).scene.floors.map((f: any) => f.name)).toEqual([
      'Térreo',
      'Primeiro andar',
    ]);
    await ok(gmS, 'token:update', {
      id: tk.goblin,
      version: await version(tk.goblin),
      patch: { floorId: upstairs.id },
    });
    expect(await seen(aliceS)).toEqual(ids('a'));
    expect(
      await ack(gmS, 'token:update', {
        id: tk.goblin,
        version: await version(tk.goblin),
        patch: { floorId: 999_999 },
      }),
    ).toMatchObject({ ok: false, error: 'bad_request' });
    // Apagar o andar leva o goblin junto; o último andar não pode ser apagado.
    await ok(gmS, 'floor:delete', { floorId: upstairs.id });
    expect(await seen(gmS)).not.toContain(tk.goblin);
    expect(await ack(gmS, 'floor:delete', { floorId })).toMatchObject({ ok: false });
    tk.goblin = (await ok(gmS, 'token:create', { sceneId, name: 'Goblin', x: 400, y: 400 })).id;
  });

  it('nome e barras configuráveis (RN-075)', async () => {
    await patchScene({ vision: { enabled: false, ambient: 'bright', exploration: false } });
    await ok(gmS, 'token:update', {
      id: tk.orc,
      version: await version(tk.orc),
      patch: { displayName: 'gm' },
    });
    const orc = (await sceneState(bobS)).tokens.find((t: any) => t.id === tk.orc);
    expect(orc.name).toBe('');
    const forGm = (await sceneState(gmS)).tokens.find((t: any) => t.id === tk.orc);
    expect(forGm.name).toBe('Orc');
    // 'owner': quem controla vê.
    await ok(gmS, 'token:update', {
      id: tk.b,
      version: await version(tk.b),
      patch: { displayName: 'owner' },
    });
    const forBob = (await sceneState(bobS)).tokens.find((t: any) => t.id === tk.b);
    const forAlice = (await sceneState(aliceS)).tokens.find((t: any) => t.id === tk.b);
    expect([forBob.name, forAlice.name]).toEqual(['B', '']);
  });

  it('o mestre trava o movimento (RN-076)', async () => {
    await patchScene({ movement: 'locked' });
    expect(await moveToken(aliceS, tk.a, 300, 300)).toMatchObject({
      ok: false,
      error: 'movement_locked',
    });
    expect(await moveToken(gmS, tk.a, 300, 300)).toMatchObject({ ok: true });
    await patchScene({ movement: 'free' });
    expect(await moveToken(aliceS, tk.a, 200, 200)).toMatchObject({ ok: true });
  });

  it('mudar a posse de um ator recalcula as fontes de visão', async () => {
    await patchScene({ vision: { enabled: true, ambient: 'bright', exploration: false } });
    const guard = await ok(gmS, 'actor:create', { name: 'Guarda', type: 'npc' });
    const token = await ok(gmS, 'token:create', {
      sceneId,
      actorId: guard.id,
      x: 100,
      y: 100,
      vision: { enabled: true, range: null },
    });
    expect(await seen(bobS)).not.toContain(token.id);
    const bobGets = visibleWhere(bobS, (l) => l.includes(token.id));
    const actor = (await ok(gmS, 'actor:list')).find((a: any) => a.id === guard.id);
    await ok(gmS, 'actor:update', {
      id: guard.id,
      version: actor.version,
      patch: { ownership: { [bob.userId]: 'owner' } },
    });
    const list = await bobGets;
    // Agora o guarda é de Bob: ele o vê e enxerga a sala através dele.
    expect(list).toContain(token.id);
    expect(list).toContain(tk.goblin);
  });
});
