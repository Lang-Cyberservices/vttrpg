import { describe, expect, it } from 'vitest';
import { effectiveOwnership, hasOwnership } from '../src/index.js';

describe('posse de atores', () => {
  it('hierarquia de níveis', () => {
    expect(hasOwnership('owner', 'observer')).toBe(true);
    expect(hasOwnership('limited', 'observer')).toBe(false);
    expect(hasOwnership('none', 'none')).toBe(true);
  });

  it('mestre é sempre dono, observador nunca controla', () => {
    expect(effectiveOwnership('gm', 'none')).toBe('owner');
    expect(effectiveOwnership('observer', 'owner')).toBe('observer');
    expect(effectiveOwnership('observer', 'limited')).toBe('limited');
    expect(effectiveOwnership('player', 'owner')).toBe('owner');
  });
});
