import { describe, expect, it } from 'vitest';
import {
  canEditToken,
  canSeeScene,
  canSeeToken,
  messageAccess,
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
