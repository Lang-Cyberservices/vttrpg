import { describe, expect, it } from 'vitest';
import { API_VERSION, PUBLIC_API_NAMES } from '@vttrpg/shared';
import { API_CALLS, SDK_API_VERSION, defineManifest } from '../src/index.js';

describe('SDK', () => {
  it('o catálogo bate com a plataforma', () => {
    expect([...API_CALLS].sort()).toEqual([...PUBLIC_API_NAMES].sort());
    expect(SDK_API_VERSION).toBe(API_VERSION);
  });

  it('defineManifest devolve o próprio manifesto', () => {
    const m = defineManifest({
      id: 'x',
      name: { 'pt-BR': 'X' },
      version: '1.0.0',
      apiVersion: '^1.0.0',
      minPlatformVersion: '0.7.0',
      license: 'MIT',
      authors: ['eu'],
      kinds: ['gm-tool'],
      dependencies: [],
      capabilities: [],
      settings: [],
      panels: [],
      packs: [],
    });
    expect(m.id).toBe('x');
  });
});
