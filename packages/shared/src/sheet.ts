/**
 * Ficha do sistema "Simples" (M2): o mestre define os campos; os valores de
 * cada ator ficam num mapa plano caminho -> valor.
 *
 *   number   'nivel'                 -> nivel
 *   resource 'pv'                    -> pv.value, pv.max
 *   text     'notas'                 -> notas
 *   boolean  'inspirado'             -> inspirado
 *
 * O formato plano deixa patches, deltas de tokens não vinculados e histórico
 * triviais: o valor efetivo de um token é `{ ...ator, ...delta }`.
 *
 * Campos podem ser derivados por fórmula (RN-033..035): `formula` num campo
 * numérico calcula o valor; `maxFormula` num recurso calcula o máximo. Fórmulas
 * enxergam números, partes de recursos e booleanos (0/1); texto não entra.
 *
 * Cada campo declara a posse mínima para ser visto (RN-005): `limited` (quem
 * vê o ator, inclusive nas barras do token), `observer` (quem vê a ficha),
 * `owner` (donos) ou `gm` (só o mestre).
 */
import { z } from 'zod';
import {
  evaluateDerived,
  validateDerived,
  type AppliedModifier,
  type ModifierInput,
} from '@vttrpg/formula';
export type { AppliedModifier, ModifierOp } from '@vttrpg/formula';
import { hasOwnership, type OwnershipLevel } from './roles.js';
import { LocalizedSchema } from './i18n.js';

export const FIELD_TYPES = ['number', 'resource', 'text', 'boolean'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const FIELD_VISIBILITIES = ['limited', 'observer', 'owner', 'gm'] as const;
export type FieldVisibility = (typeof FIELD_VISIBILITIES)[number];

export const MAX_FIELDS = 100;
export const MAX_TEXT_LENGTH = 10_000;
const NUMBER_LIMIT = 1_000_000_000;

export const FieldKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,31}$/, 'Use letras minúsculas, números e _ (começando por letra)');

const SheetNumber = z.number().finite().min(-NUMBER_LIMIT).max(NUMBER_LIMIT);

export const FieldDefSchema = z.object({
  key: FieldKeySchema,
  label: LocalizedSchema,
  type: z.enum(FIELD_TYPES),
  group: z.string().trim().max(40).default(''),
  visibility: z.enum(FIELD_VISIBILITIES).default('observer'),
  /** Só em `number`: o valor passa a ser calculado. */
  formula: z.string().trim().min(1).max(1000).optional(),
  /** Só em `resource`: o máximo passa a ser calculado. */
  maxFormula: z.string().trim().min(1).max(1000).optional(),
  /** Valor inicial: número (number/resource), texto ou booleano conforme o tipo. */
  default: z.union([SheetNumber, z.string().max(MAX_TEXT_LENGTH), z.boolean()]).optional(),
  /** Máximo inicial de um recurso. */
  defaultMax: SheetNumber.optional(),
});
export type FieldDef = z.output<typeof FieldDefSchema>;
export type FieldDefInput = z.input<typeof FieldDefSchema>;

export const SystemConfigSchema = z
  .object({ fields: z.array(FieldDefSchema).max(MAX_FIELDS) })
  .superRefine((cfg, ctx) => {
    const seen = new Set<string>();
    cfg.fields.forEach((f, i) => {
      const at = (key: string) => ['fields', i, key];
      if (seen.has(f.key)) {
        ctx.addIssue({ code: 'custom', path: at('key'), message: `Chave repetida '${f.key}'` });
      }
      seen.add(f.key);
      if (f.formula && f.type !== 'number') {
        ctx.addIssue({ code: 'custom', path: at('formula'), message: 'Só campos numéricos' });
      }
      if (f.maxFormula && f.type !== 'resource') {
        ctx.addIssue({ code: 'custom', path: at('maxFormula'), message: 'Só recursos' });
      }
      if (f.default !== undefined && typeof f.default !== DEFAULT_KIND[f.type]) {
        ctx.addIssue({ code: 'custom', path: at('default'), message: 'Tipo do valor inicial' });
      }
      if (f.defaultMax !== undefined && f.type !== 'resource') {
        ctx.addIssue({ code: 'custom', path: at('defaultMax'), message: 'Só recursos' });
      }
    });
    if (ctx.value.fields.length !== seen.size) return;
    const errors = validateDerived(derivedFormulas(cfg), numericBasePaths(cfg));
    for (const [path, message] of Object.entries(errors)) {
      const key = path.split('.')[0]!;
      const i = cfg.fields.findIndex((f) => f.key === key);
      const prop = path.endsWith('.max') ? 'maxFormula' : 'formula';
      ctx.addIssue({ code: 'custom', path: ['fields', i, prop], message });
    }
  });
export type SystemConfig = z.output<typeof SystemConfigSchema>;
export type SystemConfigInput = z.input<typeof SystemConfigSchema>;

const DEFAULT_KIND: Record<FieldType, 'number' | 'string' | 'boolean'> = {
  number: 'number',
  resource: 'number',
  text: 'string',
  boolean: 'boolean',
};

/** Ficha inicial de uma campanha nova; o mestre ajusta à vontade. */
export const DEFAULT_SYSTEM_CONFIG: SystemConfig = {
  fields: [
    {
      key: 'pv',
      label: 'Pontos de vida',
      type: 'resource',
      group: 'Recursos',
      visibility: 'observer',
      default: 10,
      defaultMax: 10,
    },
    {
      key: 'nivel',
      label: 'Nível',
      type: 'number',
      group: 'Geral',
      visibility: 'limited',
      default: 1,
    },
    {
      key: 'notas',
      label: 'Anotações',
      type: 'text',
      group: 'Notas',
      visibility: 'observer',
      default: '',
    },
  ],
};

export type SheetValue = number | string | boolean;
/** Valores planos de uma ficha: caminho -> valor. */
export type SheetValues = Record<string, SheetValue>;

export interface SheetView {
  values: SheetValues;
  /** Erros de fórmula por caminho (o campo fica sem valor). */
  errors: Record<string, string>;
  /** Valor antes dos modificadores (itens, efeitos), só nos caminhos modificados. */
  base?: Record<string, number>;
  /** De onde vem cada modificação, por caminho. */
  modifiers?: Record<string, AppliedModifier[]>;
}

/** Modificador sobre um caminho da ficha (item equipado, condição, efeito). */
export interface SheetModifier extends ModifierInput {
  path: string;
}

export class SheetError extends Error {
  constructor(
    message: string,
    public readonly path?: string,
  ) {
    super(message);
    this.name = 'SheetError';
  }
}

interface PathInfo {
  field: FieldDef;
  kind: 'number' | 'string' | 'boolean';
  derived: boolean;
}

/** Todos os caminhos da ficha, com o campo de origem e se são calculados. */
export function sheetPaths(cfg: SystemConfig): Map<string, PathInfo> {
  const out = new Map<string, PathInfo>();
  for (const field of cfg.fields) {
    switch (field.type) {
      case 'number':
        out.set(field.key, { field, kind: 'number', derived: !!field.formula });
        break;
      case 'resource':
        out.set(`${field.key}.value`, { field, kind: 'number', derived: false });
        out.set(`${field.key}.max`, { field, kind: 'number', derived: !!field.maxFormula });
        break;
      case 'text':
        out.set(field.key, { field, kind: 'string', derived: false });
        break;
      case 'boolean':
        out.set(field.key, { field, kind: 'boolean', derived: false });
        break;
    }
  }
  return out;
}

function derivedFormulas(cfg: { fields: FieldDef[] }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of cfg.fields) {
    if (f.type === 'number' && f.formula) out[f.key] = f.formula;
    if (f.type === 'resource' && f.maxFormula) out[`${f.key}.max`] = f.maxFormula;
  }
  return out;
}

function numericBasePaths(cfg: { fields: FieldDef[] }): string[] {
  const out: string[] = [];
  for (const f of cfg.fields) {
    if (f.type === 'number' && !f.formula) out.push(f.key);
    if (f.type === 'boolean') out.push(f.key);
    if (f.type === 'resource') {
      out.push(`${f.key}.value`);
      if (!f.maxFormula) out.push(`${f.key}.max`);
    }
  }
  return out;
}

function defaultFor(info: PathInfo, path: string): SheetValue {
  const { field } = info;
  if (field.type === 'resource') {
    const max = field.defaultMax ?? (typeof field.default === 'number' ? field.default : 0);
    if (path.endsWith('.max')) return max;
    return typeof field.default === 'number' ? field.default : max;
  }
  if (field.default !== undefined) return field.default;
  return info.kind === 'number' ? 0 : info.kind === 'string' ? '' : false;
}

/** Valores iniciais (só os editáveis) para um ator novo. */
export function defaultSheetValues(cfg: SystemConfig): SheetValues {
  const out: SheetValues = {};
  for (const [path, info] of sheetPaths(cfg)) if (!info.derived) out[path] = defaultFor(info, path);
  return out;
}

/**
 * Valida e normaliza alterações vindas do cliente. Só caminhos editáveis do
 * schema atual são aceitos. `null` só é permitido quando `allowNull` (delta de
 * token não vinculado: volta a usar o valor do ator).
 */
export function validateSheetChanges(
  cfg: SystemConfig,
  changes: Record<string, unknown>,
  opts: { allowNull?: boolean } = {},
): Record<string, SheetValue | null> {
  const paths = sheetPaths(cfg);
  const out: Record<string, SheetValue | null> = {};
  for (const [path, raw] of Object.entries(changes)) {
    const info = paths.get(path);
    if (!info) throw new SheetError(`Campo desconhecido '${path}'`, path);
    if (info.derived) throw new SheetError(`'${path}' é calculado por fórmula`, path);
    if (raw === null) {
      if (!opts.allowNull) throw new SheetError(`Valor obrigatório em '${path}'`, path);
      out[path] = null;
      continue;
    }
    if (info.kind === 'number') {
      const n = SheetNumber.safeParse(raw);
      if (!n.success) throw new SheetError(`'${path}' precisa ser um número`, path);
      out[path] = n.data;
    } else if (info.kind === 'string') {
      if (typeof raw !== 'string' || raw.length > MAX_TEXT_LENGTH) {
        throw new SheetError(`'${path}' precisa ser um texto de até ${MAX_TEXT_LENGTH}`, path);
      }
      out[path] = raw;
    } else {
      if (typeof raw !== 'boolean') throw new SheetError(`'${path}' precisa ser sim/não`, path);
      out[path] = raw;
    }
  }
  return out;
}

/**
 * Aplica alterações validadas sobre valores guardados. Devolve o novo mapa e a
 * lista do que mudou de fato (para o histórico, RN-036).
 */
export function applySheetChanges(
  stored: SheetValues,
  changes: Record<string, SheetValue | null>,
): {
  values: SheetValues;
  changed: { path: string; from: SheetValue | null; to: SheetValue | null }[];
} {
  const values: SheetValues = { ...stored };
  const changed: { path: string; from: SheetValue | null; to: SheetValue | null }[] = [];
  for (const [path, to] of Object.entries(changes)) {
    const from = Object.hasOwn(stored, path) ? stored[path]! : null;
    if (from === to) continue;
    if (to === null) delete values[path];
    else values[path] = to;
    changed.push({ path, from, to });
  }
  return { values, changed };
}

/**
 * Ficha completa a partir do que está guardado: preenche faltantes com o valor
 * inicial, ignora lixo de schemas antigos e calcula os derivados.
 */
export function computeSheet(
  cfg: SystemConfig,
  stored: SheetValues,
  modifiers: readonly SheetModifier[] = [],
): SheetView {
  const paths = sheetPaths(cfg);
  const values: SheetValues = {};
  const numeric: Record<string, number> = {};
  for (const [path, info] of paths) {
    if (info.derived) continue;
    const v = Object.hasOwn(stored, path) ? stored[path] : undefined;
    const value = typeof v === info.kind ? v! : defaultFor(info, path);
    values[path] = value;
    if (typeof value === 'number') numeric[path] = value;
    else if (typeof value === 'boolean') numeric[path] = value ? 1 : 0;
  }
  const byPath: Record<string, SheetModifier[]> = {};
  for (const m of modifiers) {
    const info = paths.get(m.path);
    // Só números (e máximos não calculados); nunca o valor atual de um recurso.
    if (!info || info.kind !== 'number' || modifierTargetProblem(cfg, m.path)) continue;
    (byPath[m.path] ??= []).push(m);
  }
  const formulas = derivedFormulas(cfg);
  const derived = evaluateDerived(formulas, numeric, byPath);
  for (const path of new Set([...Object.keys(formulas), ...Object.keys(byPath)])) {
    if (Object.hasOwn(derived.values, path)) values[path] = derived.values[path]!;
    else if (Object.hasOwn(derived.errors, path)) delete values[path];
  }
  const view: SheetView = { values, errors: derived.errors };
  if (Object.keys(derived.base).length > 0) {
    view.base = derived.base;
    view.modifiers = derived.applied;
  }
  return view;
}

/**
 * Este caminho pode receber modificadores? Só campos numéricos e máximos de
 * recurso; o valor atual de um recurso (PV) muda por ações, não por bônus.
 * Devolve o motivo, ou null se pode.
 */
export function modifierTargetProblem(cfg: { fields: FieldDef[] }, path: string): string | null {
  const [key, sub] = path.split('.');
  const field = cfg.fields.find((f) => f.key === key);
  if (!field) return `Campo desconhecido '${path}'`;
  if (field.type === 'number' && sub === undefined) return null;
  if (field.type === 'resource' && sub === 'max') return null;
  return `'${path}' não aceita modificadores (só números e máximos de recurso)`;
}

/** O espectador com esta posse pode ver campos com esta visibilidade? */
export function canSeeField(
  visibility: FieldVisibility,
  level: OwnershipLevel,
  isGm: boolean,
): boolean {
  if (isGm) return true;
  if (visibility === 'gm') return false;
  return hasOwnership(level, visibility);
}

/**
 * Recorta a ficha para um espectador (RN-005/RN-006): só saem do servidor os
 * campos que ele pode ver. Sem posse nenhuma, não sai nada.
 */
export function projectSheet(
  cfg: SystemConfig,
  view: SheetView,
  level: OwnershipLevel,
  isGm: boolean,
): SheetView {
  if (!isGm && level === 'none') return { values: {}, errors: {} };
  const paths = sheetPaths(cfg);
  const pick = <T>(src: Record<string, T>): Record<string, T> => {
    const out: Record<string, T> = {};
    for (const [path, v] of Object.entries(src)) {
      const info = paths.get(path);
      if (info && canSeeField(info.field.visibility, level, isGm)) out[path] = v;
    }
    return out;
  };
  const out: SheetView = { values: pick(view.values), errors: pick(view.errors) };
  if (view.base) {
    const base = pick(view.base);
    if (Object.keys(base).length > 0) {
      out.base = base;
      out.modifiers = pick(view.modifiers ?? {});
    }
  }
  return out;
}

/** Valores de uma barra de token ligada a um recurso, se visíveis. */
export function barValue(
  values: SheetValues | null | undefined,
  key: string | null,
): { value: number; max: number } | null {
  if (!values || !key) return null;
  const value = values[`${key}.value`];
  const max = values[`${key}.max`];
  if (typeof value !== 'number' || typeof max !== 'number') return null;
  return { value, max };
}
