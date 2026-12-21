import { describe, expect, it } from 'vitest';
import {
  canEditToken,
  canSeeScene,
  canSeeToken,
  messageAccess,
  isVisionSource,
  tokenDisplayVisible,
  toSightToken,
  buildSight,
  WorldCache,
  type Viewer,
} from '../src/index.js';

const gm: Viewer = { userId: 1, role: 'gm' };
const alice: Viewer = { userId: 2, role: 'player' };
const bob: Viewer = { userId: 3, role: 'player' };
const watcher: Viewer = { userId: 4, role: 'observer' };

describe('messageAccess (RN-055)', () => {
  const msg = (visibility: 'public' | 'gm' | 'blind' | 'whisper', recipients: number[] = []) => ({
    authorId: alice.userId,
    visibility,
    recipients,
  });

  it('pública: todos veem', () => {
    for (const v of [gm, alice, bob, watcher]) expect(messageAccess(msg('public'), v)).toBe('full');
  });

  it('privada: autor e mestre', () => {
    expect(messageAccess(msg('gm'), gm)).toBe('full');
    expect(messageAccess(msg('gm'), alice)).toBe('full');
    expect(messageAccess(msg('gm'), bob)).toBe('none');
    expect(messageAccess(msg('gm'), watcher)).toBe('none');
  });

  it('às cegas: só o mestre vê o resultado; o autor recebe versão oculta', () => {
    expect(messageAccess(msg('blind'), gm)).toBe('full');
    expect(messageAccess(msg('blind'), alice)).toBe('redacted');
    expect(messageAccess(msg('blind'), bob)).toBe('none');
  });

  it('direcionada: autor e destinatários, nem o mestre se não for destinatário', () => {
    const m = msg('whisper', [bob.userId]);
    expect(messageAccess(m, alice)).toBe('full');
    expect(messageAccess(m, bob)).toBe('full');
    expect(messageAccess(m, gm)).toBe('none');
    expect(messageAccess(m, watcher)).toBe('none');
  });
});

describe('tokens e cenas', () => {
  it('camada do mestre é invisível para jogadores e observadores', () => {
    expect(canSeeToken({ layer: 'gm' }, gm)).toBe(true);
    expect(canSeeToken({ layer: 'gm' }, alice)).toBe(false);
    expect(canSeeToken({ layer: 'gm' }, watcher)).toBe(false);
    expect(canSeeToken({ layer: 'tokens' }, watcher)).toBe(true);
  });

  it('jogador só vê a cena ativa', () => {
    expect(canSeeScene(5, 5, alice)).toBe(true);
    expect(canSeeScene(6, 5, alice)).toBe(false);
    expect(canSeeScene(6, 5, gm)).toBe(true);
    expect(canSeeScene(6, null, alice)).toBe(false);
  });

  it('jogador só move tokens que controla, e só posição (RN-076)', () => {
    const token = { layer: 'tokens' as const, controlledBy: [alice.userId] };
    expect(canEditToken(token, alice, ['x', 'y'])).toBe(true);
    expect(canEditToken(token, alice, ['name'])).toBe(false);
    expect(canEditToken(token, bob, ['x'])).toBe(false);
    expect(canEditToken(token, watcher, ['x'])).toBe(false);
    expect(canEditToken(token, gm, ['name', 'layer'])).toBe(true);
    expect(canEditToken({ ...token, layer: 'gm' }, alice, ['x'])).toBe(false);
  });
});

describe('visão e exibição do token (M4)', () => {
  const gm = { userId: 1, role: 'gm' as const };
  const ana = { userId: 2, role: 'player' as const };
  const bia = { userId: 3, role: 'player' as const };
  const tk = {
    layer: 'tokens' as const,
    controlledBy: [2],
    vision: { enabled: true },
  };

  it('fonte de visão: quem controla, com visão ligada, fora da camada do mestre', () => {
    expect(isVisionSource(tk, ana)).toBe(true);
    expect(isVisionSource(tk, bia)).toBe(false);
    expect(isVisionSource(tk, bia, 'owner')).toBe(true);
    expect(isVisionSource({ ...tk, vision: { enabled: false } }, ana)).toBe(false);
    expect(isVisionSource({ ...tk, layer: 'gm' }, ana)).toBe(false);
  });

  it('nome e barras seguem a configuração', () => {
    expect(tokenDisplayVisible('always', tk, bia)).toBe(true);
    expect(tokenDisplayVisible('hover', tk, bia)).toBe(true);
    expect(tokenDisplayVisible('owner', tk, bia)).toBe(false);
    expect(tokenDisplayVisible('owner', tk, ana)).toBe(true);
    expect(tokenDisplayVisible('gm', tk, ana)).toBe(false);
    expect(tokenDisplayVisible('gm', tk, gm)).toBe(true);
  });
});

describe('buildSight', () => {
  const scene = {
    id: 1,
    gridSize: 100,
    gridDistance: 1.5,
    vision: { enabled: true, ambient: 'dark' as const, exploration: false },
    fog: { enabled: false, ops: [] },
  };
  const token = {
    id: 1,
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    floorId: 1,
    layer: 'tokens' as const,
    vision: { enabled: true, range: 3 },
    light: { bright: 1.5, dim: 3, color: '#ffffff', alpha: 0.2 },
  };

  it('converte unidades da cena em pixels e junta as tochas às luzes', () => {
    expect(toSightToken(scene, token)).toMatchObject({ width: 100, vision: { range: 200 } });
    const sight = buildSight(
      scene,
      [],
      [{ x: 0, y: 0, bright: 0, dim: 1.5, floorId: 1, enabled: false }],
      [token],
    );
    expect(sight.lights).toEqual([{ x: 50, y: 50, bright: 100, dim: 200, floorId: 1 }]);
    expect(sight.world(1)).toBe(sight.world(1));
  });

  it('reaproveita o mundo enquanto as paredes não mudam', () => {
    const cache = new WorldCache();
    const wall = {
      x1: 0,
      y1: 0,
      x2: 10,
      y2: 0,
      sight: true,
      move: true,
      door: 'door' as const,
      doorState: 'closed' as const,
      floorId: 1,
    };
    const a = cache.world('1', 1, [wall]);
    expect(cache.world('1', 1, [{ ...wall }])).toBe(a);
    expect(cache.world('1', 1, [{ ...wall, doorState: 'open' }])).not.toBe(a);
  });
});
