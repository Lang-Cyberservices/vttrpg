import { describe, expect, it } from 'vitest';
import {
  computeDerived,
  evaluateDerived,
  evaluateFormula,
  FormulaError,
  formulaDependencies,
  parseFormula,
  validateDerived,
} from '../src/index.js';

const scope =
  (values: Record<string, number>) =>
  (path: string): number | undefined =>
    values[path];

describe('evaluateFormula', () => {
  it('calcula o modificador de atributo estilo d20', () => {
    const mod = (str: number) =>
      evaluateFormula(
        'floor((abilities.str.value - 10) / 2)',
        scope({ 'abilities.str.value': str }),
      );
    expect(mod(10)).toBe(0);
    expect(mod(18)).toBe(4);
    expect(mod(7)).toBe(-2);
  });

  it('precedência, associatividade e unários', () => {
    const e = (s: string) => evaluateFormula(s, () => undefined);
    expect(e('2 + 3 * 4')).toBe(14);
    expect(e('2 ^ 3 ^ 2')).toBe(512);
    expect(e('-2 ^ 2')).toBe(-4);
    expect(e('10 % 4')).toBe(2);
    expect(e('!0 + !5')).toBe(1);
    expect(e('1 < 2 && 3 > 4')).toBe(0);
    expect(e('1 < 2 || 3 > 4')).toBe(1);
    expect(e('true ? 1 : 2')).toBe(1);
    expect(e('0 ? 1 : 0 ? 2 : 3')).toBe(3);
  });

  it('funções da lista fechada', () => {
    const e = (s: string) => evaluateFormula(s, () => undefined);
    expect(e('max(1, 5, 3)')).toBe(5);
    expect(e('clamp(15, 0, 10)')).toBe(10);
    expect(e('round(2.5) + ceil(0.1)')).toBe(4);
  });

  it('aceita @ como prefixo opcional de referência', () => {
    expect(evaluateFormula('@level * 2', scope({ level: 3 }))).toBe(6);
  });

  it('não executa código: funções e propriedades fora da lista são erro', () => {
    const e = (s: string) => () => evaluateFormula(s, () => undefined);
    expect(e('constructor(1)')).toThrow(FormulaError);
    expect(e('eval(1)')).toThrow("Função desconhecida 'eval'");
    expect(e('toString(1)')).toThrow(FormulaError);
    expect(e('process.exit')).toThrow("Referência desconhecida 'process.exit'");
    expect(() => parseFormula('a; b')).toThrow(FormulaError);
    expect(() => parseFormula('"x"')).toThrow(FormulaError);
    expect(() => parseFormula('a[0]')).toThrow(FormulaError);
  });

  it('erros claros', () => {
    expect(() => parseFormula('1 +')).toThrow('incompleta');
    expect(() => parseFormula('(1 + 2')).toThrow("Esperado ')'");
    expect(() => parseFormula('1 2')).toThrow('inesperado');
    expect(() => evaluateFormula('1 / 0', () => undefined)).toThrow('Divisão por zero');
    expect(() => evaluateFormula('max()', () => undefined)).toThrow('argumento');
    expect(() => parseFormula('('.repeat(100) + '1' + ')'.repeat(100))).toThrow('aninhada');
    expect(() => parseFormula('1+'.repeat(600) + '1')).toThrow('caracteres');
  });
});

describe('formulaDependencies', () => {
  it('lista referências sem repetir', () => {
    expect(formulaDependencies('a + b.c * a + max(d, 1)')).toEqual(['a', 'b.c', 'd']);
  });
});

describe('computeDerived', () => {
  it('resolve campos derivados em cadeia, em qualquer ordem de declaração', () => {
    const result = computeDerived(
      {
        'attack.bonus': 'str.mod + prof',
        'str.mod': 'floor((str.value - 10) / 2)',
        prof: '2 + floor((level - 1) / 4)',
      },
      { 'str.value': 16, level: 5 },
    );
    expect(result['str.mod']).toBe(3);
    expect(result.prof).toBe(3);
    expect(result['attack.bonus']).toBe(6);
  });

  it('recalcula quando um atributo base muda (RN-035)', () => {
    const defs = { 'str.mod': 'floor((str.value - 10) / 2)' };
    expect(computeDerived(defs, { 'str.value': 10 })['str.mod']).toBe(0);
    expect(computeDerived(defs, { 'str.value': 20 })['str.mod']).toBe(5);
  });

  it('detecta ciclos', () => {
    expect(() => computeDerived({ a: 'b + 1', b: 'c + 1', c: 'a + 1' }, {})).toThrow(
      /Ciclo.*a -> b -> c -> a/,
    );
  });

  it('campo derivado não pode ser editado diretamente (RN-034)', () => {
    expect(() => computeDerived({ a: '1' }, { a: 5 })).toThrow('não pode ser editado');
  });
});

describe('validateDerived', () => {
  it('aceita definições corretas', () => {
    expect(validateDerived({ mod: 'floor((str - 10) / 2)', atk: 'mod + 2' }, ['str'])).toEqual({});
  });

  it('aponta sintaxe, referência, função desconhecida e ciclo por campo', () => {
    const errors = validateDerived(
      { a: '1 +', b: 'nada + 1', c: 'hack(1)', d: 'e + 1', e: 'd + 1', ok: 'x * 2' },
      ['x'],
    );
    expect(Object.keys(errors).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(errors.b).toMatch(/nada/);
    expect(errors.c).toMatch(/hack/);
    expect(errors.d).toMatch(/Ciclo/);
  });

  it('recusa derivar um campo editável', () => {
    expect(validateDerived({ x: '1' }, ['x']).x).toMatch(/não pode ser editado/);
  });
});

describe('evaluateDerived', () => {
  it('calcula o que dá e isola erros sem lançar', () => {
    const { values, errors } = evaluateDerived(
      { half: 'x / y', twice: 'half * 2', ok: 'x + 1' },
      { x: 4, y: 0 },
    );
    expect(values.ok).toBe(5);
    expect(values.half).toBeUndefined();
    expect(errors.half).toMatch(/Divisão por zero/);
    expect(errors.twice).toMatch(/half/);
  });

  it('não entra em laço com ciclo', () => {
    const { errors } = evaluateDerived({ a: 'b', b: 'a' }, {});
    expect(Object.keys(errors).length).toBeGreaterThan(0);
  });
});
