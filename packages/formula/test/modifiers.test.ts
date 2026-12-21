import { describe, expect, it } from 'vitest';
import { evaluateDerived, type ModifierInput } from '../src/index.js';

const mod = (op: ModifierInput['op'], value: string, extra: Partial<ModifierInput> = {}) => ({
  op,
  value,
  source: extra.source ?? `${op} ${value}`,
  ...extra,
});

describe('modificadores no cálculo dos derivados', () => {
  it('set (maior prioridade, depois maior valor), depois add, depois limites', () => {
    const r = evaluateDerived(
      {},
      { ca: 10, des_mod: 3 },
      {
        ca: [
          mod('add', '2', { source: 'Escudo' }),
          mod('set', '11 + min(des_mod, 2)', { source: 'Couro' }),
          mod('set', '16', { source: 'Cota', priority: -1 }),
          mod('atMost', '14', { source: 'Teto' }),
        ],
      },
    );
    expect(r.values.ca).toBe(14);
    expect(r.base.ca).toBe(10);
    expect(r.applied.ca).toEqual([
      { source: 'Couro', op: 'set', value: 13 },
      { source: 'Escudo', op: 'add', value: 2 },
      { source: 'Teto', op: 'atMost', value: 14 },
    ]);
  });

  it('derivados enxergam o valor modificado; constantes por modificador', () => {
    const r = evaluateDerived(
      { for_mod: 'floor((for - 10) / 2)', ataque: 'for_mod + 2' },
      { for: 12 },
      { for: [mod('add', '_item.bonus', { constants: { '_item.bonus': 4 } })] },
    );
    expect(r.values).toMatchObject({ for: 16, for_mod: 3, ataque: 5 });
    expect(r.base).toEqual({ for: 12 });
  });

  it('modificador sobre derivado usa a fórmula como base', () => {
    const r = evaluateDerived({ ini: 'des' }, { des: 2 }, { ini: [mod('add', '5')] });
    expect(r.values.ini).toBe(7);
    expect(r.base.ini).toBe(2);
  });

  it('ciclo entre modificadores vira erro só nos campos envolvidos', () => {
    const r = evaluateDerived(
      {},
      { a: 1, b: 1, c: 1 },
      { a: [mod('add', 'b')], b: [mod('add', 'a')] },
    );
    expect(r.errors.a ?? r.errors.b).toMatch(/Ciclo|erro/);
    expect(r.values.c).toBe(1);
  });

  it('caminho que não existe e referência desconhecida', () => {
    const r = evaluateDerived({}, { a: 1 }, { zzz: [mod('add', '1')], a: [mod('add', 'nada')] });
    expect(r.values.zzz).toBeUndefined();
    expect(r.errors.a).toMatch(/nada/);
    expect(r.values.a).toBeUndefined();
  });
});
