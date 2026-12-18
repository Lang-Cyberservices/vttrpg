import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SYSTEM_CONFIG,
  SheetError,
  SystemConfigSchema,
  applySheetChanges,
  barValue,
  canEditToken,
  computeSheet,
  defaultSheetValues,
  projectSheet,
  validateSheetChanges,
  type SystemConfig,
} from '../src/index.js';

const cfg: SystemConfig = SystemConfigSchema.parse({
  fields: [
    { key: 'for', label: 'Força', type: 'number', default: 10, visibility: 'observer' },
    { key: 'mod', label: 'Mod', type: 'number', formula: 'floor((for - 10) / 2)' },
    { key: 'nivel', label: 'Nível', type: 'number', default: 1, visibility: 'limited' },
    {
      key: 'pv',
      label: 'PV',
      type: 'resource',
      default: 8,
      maxFormula: '8 + nivel * 2',
      visibility: 'owner',
    },
    { key: 'segredo', label: 'Segredo', type: 'text', visibility: 'gm' },
    { key: 'vivo', label: 'Vivo', type: 'boolean', default: true },
  ],
});

describe('SystemConfigSchema', () => {
  it('aceita a ficha padrão', () => {
    expect(SystemConfigSchema.safeParse(DEFAULT_SYSTEM_CONFIG).success).toBe(true);
  });

  it('aponta erros no campo certo', () => {
    const r = SystemConfigSchema.safeParse({
      fields: [
        { key: 'a', label: 'A', type: 'number', formula: 'b + 1' },
        { key: 'b', label: 'B', type: 'number', formula: 'a + 1' },
        { key: 'c', label: 'C', type: 'text', formula: '1' },
        { key: 'd', label: 'D', type: 'number', formula: 'nada' },
      ],
    });
    expect(r.success).toBe(false);
    const paths = r.error!.issues.map((i) => i.path.join('.'));
    expect(paths).toEqual(
      expect.arrayContaining([
        'fields.0.formula',
        'fields.1.formula',
        'fields.2.formula',
        'fields.3.formula',
      ]),
    );
  });

  it('recusa chaves repetidas e inválidas', () => {
    expect(
      SystemConfigSchema.safeParse({
        fields: [
          { key: 'a', label: 'A', type: 'number' },
          { key: 'a', label: 'A2', type: 'number' },
        ],
      }).success,
    ).toBe(false);
    expect(
      SystemConfigSchema.safeParse({ fields: [{ key: 'Força', label: 'x', type: 'number' }] })
        .success,
    ).toBe(false);
  });
});

describe('computeSheet', () => {
  it('preenche padrões, calcula derivados e ignora lixo', () => {
    const view = computeSheet(cfg, { for: 16, lixo: 3, 'pv.value': 'x' as never });
    expect(view.values).toMatchObject({
      for: 16,
      mod: 3,
      nivel: 1,
      'pv.value': 8,
      'pv.max': 10,
      segredo: '',
      vivo: true,
    });
    expect(view.values.lixo).toBeUndefined();
    expect(view.errors).toEqual({});
  });

  it('defaultSheetValues não inclui derivados', () => {
    const d = defaultSheetValues(cfg);
    expect(d.mod).toBeUndefined();
    expect(d['pv.max']).toBeUndefined();
    expect(d['pv.value']).toBe(8);
  });
});

describe('projectSheet', () => {
  const view = computeSheet(cfg, {});
  it('mestre vê tudo; sem posse não vê nada', () => {
    expect(Object.keys(projectSheet(cfg, view, 'none', true).values)).toHaveLength(7);
    expect(projectSheet(cfg, view, 'none', false).values).toEqual({});
  });

  it('cada nível vê só o que a visibilidade permite', () => {
    expect(Object.keys(projectSheet(cfg, view, 'limited', false).values)).toEqual(['nivel']);
    const obs = projectSheet(cfg, view, 'observer', false).values;
    expect(obs.for).toBe(10);
    expect(obs['pv.value']).toBeUndefined();
    const owner = projectSheet(cfg, view, 'owner', false).values;
    expect(owner['pv.max']).toBe(10);
    expect(owner.segredo).toBeUndefined();
  });
});

describe('validateSheetChanges / applySheetChanges', () => {
  it('valida tipo e recusa derivados e desconhecidos', () => {
    expect(validateSheetChanges(cfg, { for: 12, 'pv.value': 3, vivo: false })).toEqual({
      for: 12,
      'pv.value': 3,
      vivo: false,
    });
    expect(() => validateSheetChanges(cfg, { mod: 1 })).toThrow(SheetError);
    expect(() => validateSheetChanges(cfg, { 'pv.max': 1 })).toThrow(/fórmula/);
    expect(() => validateSheetChanges(cfg, { xyz: 1 })).toThrow(/desconhecido/);
    expect(() => validateSheetChanges(cfg, { for: '12' })).toThrow(/número/);
    expect(() => validateSheetChanges(cfg, { for: null })).toThrow();
    expect(validateSheetChanges(cfg, { for: null }, { allowNull: true })).toEqual({ for: null });
  });

  it('registra só o que mudou e remove com null', () => {
    const { values, changed } = applySheetChanges(
      { for: 10, nivel: 2 },
      { for: 10, nivel: null, vivo: false },
    );
    expect(values).toEqual({ for: 10, vivo: false });
    expect(changed).toEqual([
      { path: 'nivel', from: 2, to: null },
      { path: 'vivo', from: null, to: false },
    ]);
  });
});

describe('barValue e canEditToken com posse', () => {
  it('barValue lê partes do recurso', () => {
    expect(barValue({ 'pv.value': 3, 'pv.max': 10 }, 'pv')).toEqual({ value: 3, max: 10 });
    expect(barValue({ 'pv.value': 3 }, 'pv')).toBeNull();
    expect(barValue(null, 'pv')).toBeNull();
  });

  it('dono do ator move o token; não altera outros campos', () => {
    const token = { layer: 'tokens' as const, controlledBy: [] };
    const player = { userId: 5, role: 'player' as const };
    expect(canEditToken(token, player, ['x'])).toBe(false);
    expect(canEditToken(token, player, ['x', 'y'], 'owner')).toBe(true);
    expect(canEditToken(token, player, ['name'], 'owner')).toBe(false);
    expect(canEditToken(token, player, ['x'], 'observer')).toBe(false);
  });
});
