import { describe, expect, it } from 'vitest';
import { buildExpression, describePool } from '../src/game/dice-pool.js';

describe('buildExpression', () => {
  it('conjunto vazio não rola', () => {
    expect(buildExpression({})).toBeNull();
    expect(buildExpression({}, 3)).toBeNull();
  });

  it('junta os dados na ordem do menu, com modificador', () => {
    expect(buildExpression({ 8: 1, 6: 3 })).toBe('3d6+1d8');
    expect(buildExpression({ 6: 3 }, 2)).toBe('3d6+2');
    expect(buildExpression({ 20: 1 }, -1)).toBe('1d20-1');
    expect(buildExpression({ 20: 1 }, 0)).toBe('1d20');
  });

  it('d100 vira d%', () => {
    expect(buildExpression({ 100: 2 })).toBe('2d%');
  });

  it('modificador fracionário é truncado', () => {
    expect(buildExpression({ 4: 1 }, 2.7)).toBe('1d4+2');
  });
});

describe('describePool', () => {
  it('texto com espaços para mostrar', () => {
    expect(describePool({ 6: 3, 8: 1 }, -2)).toBe('3d6 + 1d8 - 2');
    expect(describePool({})).toBe('');
  });
});
