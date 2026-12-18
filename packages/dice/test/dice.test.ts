import { describe, expect, it } from 'vitest';
import { cryptoRng, DiceSyntaxError, parseDice, roll, sequenceRng } from '../src/index.js';

describe('parseDice', () => {
  it('entende as expressões da spec (RN-051)', () => {
    for (const expr of ['1d20', '2d6', '1d20+5', '4d6kh3', '2d8+3']) {
      expect(() => parseDice(expr)).not.toThrow();
    }
  });

  it('aceita d sem quantidade, d% e maiúsculas', () => {
    expect(parseDice('d20')).toMatchObject({ type: 'dice', count: 1, sides: 20 });
    expect(parseDice('D%')).toMatchObject({ type: 'dice', count: 1, sides: 100 });
  });

  it('respeita precedência de operadores', () => {
    expect(roll('2+3*4').total).toBe(14);
    expect(roll('(2+3)*4').total).toBe(20);
    expect(roll('10-2-3').total).toBe(5);
    expect(roll('7/2').total).toBe(3);
    expect(roll('-3+5').total).toBe(2);
  });

  it.each([
    ['', 'Expressão incompleta'],
    ['1d', 'faces'],
    ['0d6', '>= 1'],
    ['1d0', '1 face'],
    ['2d6+', 'incompleta'],
    ['1d20 + abc', 'inesperado'],
    ['(1d6', "')'"],
    ['3d6kh4', 'inválida'],
    ['4d6kh3dl1', 'Apenas um'],
    ['1d1!', 'd1'],
    ['1d6r6', 'todas as faces'],
    ['1001d6', 'No máximo 1000'],
    ['1d10001', 'faces'],
  ])('rejeita %j', (expr, msg) => {
    expect(() => parseDice(expr)).toThrow(DiceSyntaxError);
    expect(() => parseDice(expr)).toThrow(msg);
  });

  it('rejeita expressões longas demais', () => {
    expect(() => parseDice('1+'.repeat(300) + '1')).toThrow('caracteres');
  });

  it('divisão por zero é erro', () => {
    expect(() => roll('1/0')).toThrow('Divisão por zero');
  });
});

describe('roll', () => {
  it('soma dados e modificador fixo', () => {
    const r = roll('2d8+3', { rng: sequenceRng([4, 7]) });
    expect(r.total).toBe(14);
    expect(r.terms).toHaveLength(1);
    expect(r.terms[0]!.dice.map((d) => d.value)).toEqual([4, 7]);
    expect(r.rendered).toBe('2d8[4,7] + 3');
  });

  it('4d6kh3 mantém os três maiores', () => {
    const r = roll('4d6kh3', { rng: sequenceRng([6, 1, 5, 3]) });
    expect(r.total).toBe(14);
    expect(r.terms[0]!.dice.map((d) => d.kept)).toEqual([true, false, true, true]);
    expect(r.rendered).toBe('4d6kh3[6,~1,5,3]');
  });

  it('k é atalho para kh, kl mantém o menor (desvantagem)', () => {
    expect(roll('2d20k', { rng: sequenceRng([3, 17]) }).total).toBe(17);
    expect(roll('2d20kl1', { rng: sequenceRng([3, 17]) }).total).toBe(3);
  });

  it('dh e dl descartam', () => {
    expect(roll('4d6dl1', { rng: sequenceRng([2, 2, 6, 4]) }).total).toBe(12);
    expect(roll('3d6dh1', { rng: sequenceRng([6, 1, 6]) }).total).toBe(7);
  });

  it('explode no valor máximo', () => {
    const r = roll('2d6!', { rng: sequenceRng([6, 6, 2, 3]) });
    expect(r.total).toBe(17);
    expect(r.terms[0]!.dice.map((d) => d.exploded)).toEqual([false, true, true, false]);
  });

  it('limita o número de explosões', () => {
    const r = roll('1d6!', { rng: () => 6, maxExplosions: 5 });
    expect(r.terms[0]!.dice).toHaveLength(6);
    expect(r.total).toBe(36);
  });

  it('rerrola uma vez valores <= limiar', () => {
    const r = roll('2d6r2', { rng: sequenceRng([1, 1, 5]) });
    // primeiro dado: 1 -> rerrola -> 1 (mantém), segundo dado: 5
    expect(r.total).toBe(6);
    expect(r.terms[0]!.dice.map((d) => [d.value, d.kept, d.rerolled])).toEqual([
      [1, false, true],
      [1, true, false],
      [5, true, false],
    ]);
  });

  it('vários termos de dados', () => {
    const r = roll('1d20 + 1d4 - 1', { rng: sequenceRng([12, 3]) });
    expect(r.total).toBe(14);
    expect(r.terms.map((t) => t.notation)).toEqual(['1d20', '1d4']);
    expect(r.expression).toBe('1d20+1d4-1');
  });

  it('cryptoRng fica sempre no intervalo e cobre todas as faces', () => {
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) {
      const v = cryptoRng(6);
      expect(v).toBeGreaterThanOrEqual(1);
      expect(v).toBeLessThanOrEqual(6);
      seen.add(v);
    }
    expect(seen.size).toBe(6);
    expect(cryptoRng(1)).toBe(1);
  });
});
