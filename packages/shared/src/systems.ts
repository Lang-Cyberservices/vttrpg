/**
 * Sistemas de RPG como pacotes de dados (RN-020..026, spec-review §4).
 *
 * Cada sistema é uma pasta `systems/<id>/` com um `system.json` validado por
 * `SystemManifestSchema`: identificação, compatibilidade com o núcleo,
 * catálogo de campos, tipos de ator (com layout de ficha), tipos de item,
 * ações declarativas e configurações da campanha. Nada de código executável.
 */
import { z } from 'zod';
import { parseDice } from '@vttrpg/dice';
import { formulaDependencies, parseFormula } from '@vttrpg/formula';
import { LocalizedSchema, type Localized } from './i18n.js';
import { OWNERSHIP_LEVELS, type OwnershipLevel } from './roles.js';
import {
  FieldDefSchema,
  FieldKeySchema,
  SystemConfigSchema,
  modifierTargetProblem,
  sheetPaths,
  type FieldDef,
  type SheetValue,
  type SystemConfig,
} from './sheet.js';
import { compareVersions, isValidRange, isValidVersion, parseVersion } from './semver.js';

/** Versão do núcleo contra a qual os sistemas declaram compatibilidade (RN-025). */
export const CORE_VERSION = '0.8.0';

const LEVELS = Object.keys(OWNERSHIP_LEVELS) as [OwnershipLevel, ...OwnershipLevel[]];
export const SemverSchema = z.string().refine(isValidVersion, 'Versão inválida (use x.y.z)');
export const RangeSchema = z.string().refine(isValidRange, 'Faixa de versões inválida');
const Formula = z.string().trim().min(1).max(500);

// ---------- Ações declarativas (RN-102) ----------

/**
 * Passos de uma ação, executados em ordem no servidor:
 * - roll: rola uma expressão de dados com `@campo` (ex.: `1d20 + @for_mod`);
 *   o total fica em `_roll` para os passos seguintes.
 * - modify: altera um valor numérico da própria ficha com uma fórmula
 *   (`_roll`, campos e `_cfg.<config>`), com limites opcionais.
 * - message: escreve no chat; `{caminho}` é trocado pelo valor (e `{name}`
 *   pelo nome do ator).
 * - consume: gasta unidades do item que disparou a ação (só em ações de
 *   item); recusa se não houver o bastante (RN-044).
 *
 * Em ações de item, `_item.<campo>` lê os campos do item. Em dano e cura
 * (RN-066), `_amount` é o valor aplicado. Em `roll`, um campo de texto que
 * seja uma expressão de dados (`1d6+2`) entra entre parênteses.
 */
export const ActionStepSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('roll'), formula: Formula, label: LocalizedSchema.optional() }),
  z.object({
    type: z.literal('modify'),
    path: z.string().max(80),
    op: z.enum(['add', 'sub', 'set']),
    value: Formula,
    min: Formula.optional(),
    max: Formula.optional(),
  }),
  z.object({ type: z.literal('message'), text: LocalizedSchema }),
  z.object({ type: z.literal('consume'), amount: Formula.default('1') }),
]);
export type ActionStep = z.infer<typeof ActionStepSchema>;

export const ActionDefSchema = z.object({
  id: FieldKeySchema,
  label: LocalizedSchema,
  steps: z.array(ActionStepSchema).min(1).max(10),
});
export type ActionDef = z.infer<typeof ActionDefSchema>;

// ---------- Modificadores (RN-045, RN-065) ----------

/**
 * Modificador de um item equipado ou de uma condição sobre um caminho
 * numérico da ficha: `add` soma; `set` substitui (vence a maior prioridade,
 * depois o maior valor); `atLeast`/`atMost` limitam o resultado.
 */
export const ModifierDefSchema = z.object({
  path: z.string().max(80),
  op: z.enum(['add', 'set', 'atLeast', 'atMost']),
  value: Formula,
  priority: z.number().int().min(-100).max(100).optional(),
});
export type ModifierDef = z.infer<typeof ModifierDefSchema>;

// ---------- Layout declarativo da ficha (RN-031/RN-032) ----------

/**
 * Entrada de um grupo: a chave de um campo; ou um campo com um valor
 * secundário (`sub`, ex.: o modificador ao lado do atributo) e uma ação ao
 * clicar (`roll`); ou um botão de ação.
 */
export const SheetEntrySchema = z.union([
  FieldKeySchema,
  z.object({
    field: FieldKeySchema,
    /** Campo mostrado ao lado, menor (ex.: o modificador). */
    sub: FieldKeySchema.optional(),
    /** Ação executada ao clicar no rótulo. */
    roll: FieldKeySchema.optional(),
    /** Campo sim/não mostrado como caixa antes do rótulo (ex.: proficiência). */
    toggle: FieldKeySchema.optional(),
  }),
  z.object({ action: FieldKeySchema }),
]);
export type SheetEntry = z.infer<typeof SheetEntrySchema>;

export const SheetGroupSchema = z.object({
  label: LocalizedSchema.optional(),
  columns: z.number().int().min(1).max(4).default(1),
  entries: z.array(SheetEntrySchema).min(1).max(60),
});
export type SheetGroup = z.infer<typeof SheetGroupSchema>;

export const SheetLayoutSchema = z.object({
  tabs: z
    .array(
      z.object({
        id: FieldKeySchema,
        label: LocalizedSchema,
        groups: z.array(SheetGroupSchema).min(1).max(20),
      }),
    )
    .min(1)
    .max(12),
});
export type SheetLayout = z.infer<typeof SheetLayoutSchema>;

// ---------- Manifesto (RN-021) ----------

export const ActorTypeDefSchema = z.object({
  id: FieldKeySchema,
  label: LocalizedSchema,
  /** Chaves do catálogo de campos usadas por este tipo. Ignorado em sistemas personalizáveis. */
  fields: z.array(FieldKeySchema).default([]),
  sheet: SheetLayoutSchema.optional(),
  /** Ações disponíveis além das referenciadas no layout. */
  actions: z.array(FieldKeySchema).default([]),
  /** Tokens novos deste tipo nascem vinculados ao ator? */
  defaultLink: z.boolean().default(false),
  /** Posse padrão de atores novos deste tipo. */
  defaultOwnership: z.enum(LEVELS).default('none'),
  /** Jogadores podem criar atores deste tipo? */
  playerCreatable: z.boolean().default(false),
  /** Visão dos tokens novos deste tipo (RN-073); alcance de visão no escuro em unidades da cena. */
  tokenVision: z
    .object({
      enabled: z.boolean(),
      range: z.number().min(0).max(10_000).nullable().default(null),
    })
    .optional(),
  /** Iniciativa deste tipo (expressão de dados); senão, a de `combat`. */
  initiative: Formula.optional(),
  /** Ação que aplica dano a este tipo (RN-066), com `_amount`. */
  damage: FieldKeySchema.optional(),
  /** Ação que aplica cura a este tipo, com `_amount`. */
  healing: FieldKeySchema.optional(),
});
export type ActorTypeDef = z.infer<typeof ActorTypeDefSchema>;

/** Espaço de equipamento (RN-043): mão principal, cabeça… */
export const SlotDefSchema = z.object({
  id: FieldKeySchema,
  label: LocalizedSchema,
  /** Quantos itens cabem ao mesmo tempo (ex.: dois anéis). */
  max: z.number().int().min(1).max(10).default(1),
});
export type SlotDef = z.infer<typeof SlotDefSchema>;

export const ItemTypeDefSchema = z.object({
  id: FieldKeySchema,
  label: LocalizedSchema,
  /** Emoji mostrado no inventário. */
  icon: z.string().max(8).optional(),
  /** Campos do catálogo que o item tem (RN-042). */
  fields: z.array(FieldKeySchema).default([]),
  /** Tipos de ator que podem ter este item; vazio = todos. */
  actorTypes: z.array(FieldKeySchema).default([]),
  /** Itens empilháveis têm quantidade (RN-044). */
  stackable: z.boolean().default(false),
  /** Apagar o item quando a quantidade chega a zero (poções). */
  deleteWhenEmpty: z.boolean().default(false),
  /** Espaços onde pode ser equipado (RN-043). */
  slots: z.array(FieldKeySchema).default([]),
  /** Modificadores valem sempre, sem precisar equipar. */
  passive: z.boolean().default(false),
  /** Modificadores na ficha de quem equipa (RN-045); `_item.<campo>` lê o item. */
  modifiers: z.array(ModifierDefSchema).max(20).default([]),
  /** Ações do item (atacar, beber); podem usar `_item.*` e `consume`. */
  actions: z.array(FieldKeySchema).max(10).default([]),
});
export type ItemTypeDef = z.infer<typeof ItemTypeDefSchema>;

/** Condição definida pelo sistema (RN-065): envenenado, caído… */
export const ConditionDefSchema = z.object({
  id: FieldKeySchema,
  label: LocalizedSchema,
  /** Emoji mostrado no token. */
  icon: z.string().min(1).max(8),
  description: LocalizedSchema.optional(),
  modifiers: z.array(ModifierDefSchema).max(20).default([]),
});
export type ConditionDef = z.infer<typeof ConditionDefSchema>;

/** Regras de combate do sistema (RN-060). */
export const CombatDefSchema = z.object({
  /** Expressão de dados da iniciativa, com `@campo` (ex.: `1d20 + @iniciativa`). */
  initiative: Formula,
  /** Fórmula de desempate (maior vence), ex.: `@des`. */
  tiebreak: Formula.optional(),
});

export const SettingDefSchema = z.object({
  key: FieldKeySchema,
  label: LocalizedSchema,
  type: z.enum(['number', 'boolean', 'text']),
  default: z.union([z.number().finite(), z.boolean(), z.string().max(500)]),
});
export type SettingDef = z.infer<typeof SettingDefSchema>;

/**
 * Automações do sistema (RN-104): quando um evento de combate acontece, roda
 * uma ação do sistema na ficha do sujeito, se a condição `if` (fórmula sobre
 * a ficha; diferente de zero = verdadeiro) valer. `combat.turn` usa o
 * combatente que ganhou a vez; `combat.started`, cada combatente.
 * Roda com a autoridade do mestre e não dispara outras automações.
 */
export const AUTOMATION_EVENTS = ['combat.turn', 'combat.started'] as const;
export const AutomationDefSchema = z.object({
  on: z.enum(AUTOMATION_EVENTS),
  if: Formula.optional(),
  action: FieldKeySchema,
  /** Só para estes tipos de ator (padrão: todos que têm a ação). */
  actorTypes: z.array(FieldKeySchema).max(20).optional(),
  visibility: z.enum(['public', 'gm']).default('public'),
});
export type AutomationDef = z.infer<typeof AutomationDefSchema>;

export const SystemIdSchema = z.string().regex(/^[a-z][a-z0-9-]{1,40}$/, 'Identificador inválido');

export const SystemManifestSchema = z
  .object({
    id: SystemIdSchema,
    name: LocalizedSchema,
    description: LocalizedSchema.optional(),
    author: z.string().trim().min(1).max(200),
    version: SemverSchema,
    /** Versão mínima compatível do núcleo; a major precisa ser a mesma. */
    minPlatformVersion: SemverSchema,
    license: z.string().max(100).optional(),
    /** Texto de atribuição exigido pela licença do conteúdo. */
    attribution: z.string().max(2000).optional(),
    url: z.url().optional(),
    dependencies: z
      .array(z.object({ id: SystemIdSchema, version: RangeSchema }))
      .max(20)
      .default([]),
    /** O mestre pode redefinir os campos por campanha (sistema "Simples"). */
    customizableFields: z.boolean().default(false),
    fields: z.array(FieldDefSchema).max(300),
    actorTypes: z.array(ActorTypeDefSchema).min(1).max(20),
    itemTypes: z.array(ItemTypeDefSchema).max(50).default([]),
    actions: z.array(ActionDefSchema).max(300).default([]),
    settings: z.array(SettingDefSchema).max(50).default([]),
    slots: z.array(SlotDefSchema).max(20).default([]),
    conditions: z.array(ConditionDefSchema).max(60).default([]),
    combat: CombatDefSchema.optional(),
    automations: z.array(AutomationDefSchema).max(50).default([]),
  })
  .superRefine((m, ctx) => {
    const issue = (path: PropertyKey[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    const dupes = (list: string[], path: string) => {
      const seen = new Set<string>();
      list.forEach((id, i) => {
        if (seen.has(id)) issue([path, i], `Identificador repetido '${id}'`);
        seen.add(id);
      });
    };
    dupes(
      m.actorTypes.map((t) => t.id),
      'actorTypes',
    );
    dupes(
      m.actions.map((a) => a.id),
      'actions',
    );
    dupes(
      m.settings.map((s) => s.key),
      'settings',
    );
    dupes(
      m.itemTypes.map((t) => t.id),
      'itemTypes',
    );
    dupes(
      m.slots.map((t) => t.id),
      'slots',
    );
    dupes(
      m.conditions.map((t) => t.id),
      'conditions',
    );

    // O catálogo inteiro precisa ser coerente (chaves únicas, fórmulas válidas).
    const catalog = SystemConfigSchema.safeParse({ fields: m.fields });
    if (!catalog.success) {
      for (const i of catalog.error.issues) issue(i.path, i.message);
      return;
    }
    m.settings.forEach((s, i) => {
      if (typeof s.default !== s.type) issue(['settings', i, 'default'], 'Tipo do valor padrão');
    });
    const fieldKeys = new Set(m.fields.map((f) => f.key));
    const actionIds = new Set(m.actions.map((a) => a.id));

    m.actorTypes.forEach((t, ti) => {
      const typeFields = m.customizableFields
        ? m.fields
        : t.fields.map((k) => m.fields.find((f) => f.key === k));
      t.fields.forEach((k, i) => {
        if (!fieldKeys.has(k)) issue(['actorTypes', ti, 'fields', i], `Campo desconhecido '${k}'`);
      });
      if (typeFields.some((f) => !f)) return;
      const cfg = { fields: typeFields as FieldDef[] };
      // Derivados do tipo só podem depender de campos do próprio tipo.
      const sub = SystemConfigSchema.safeParse(cfg);
      if (!sub.success) {
        for (const i of sub.error.issues) {
          issue(['actorTypes', ti, 'fields'], `${String(i.path.join('.'))}: ${i.message}`);
        }
        return;
      }
      const keys = new Set(cfg.fields.map((f) => f.key));
      const refs = layoutRefs(t.sheet);
      for (const k of refs.fields) {
        if (!keys.has(k)) issue(['actorTypes', ti, 'sheet'], `Campo '${k}' não pertence ao tipo`);
      }
      for (const a of [...refs.actions, ...t.actions]) {
        if (!actionIds.has(a)) issue(['actorTypes', ti], `Ação desconhecida '${a}'`);
      }
      for (const id of new Set([...refs.actions, ...t.actions])) {
        const action = m.actions.find((a) => a.id === id);
        if (!action) continue;
        for (const err of validateAction(action, sub.data, m.settings)) {
          issue(['actorTypes', ti, 'actions'], `${id}: ${err}`);
        }
      }
      for (const kind of ['damage', 'healing'] as const) {
        const id = t[kind];
        if (!id) continue;
        const action = m.actions.find((a) => a.id === id);
        if (!action) {
          issue(['actorTypes', ti, kind], `Ação desconhecida '${id}'`);
          continue;
        }
        for (const err of validateAction(action, sub.data, m.settings, { amount: true })) {
          issue(['actorTypes', ti, kind], `${id}: ${err}`);
        }
      }
      const initiative = t.initiative ?? m.combat?.initiative;
      if (initiative) {
        for (const err of validateDice(initiative, sub.data, m.settings)) {
          issue(['actorTypes', ti, 'initiative'], err);
        }
      }
      if (m.combat?.tiebreak) {
        for (const err of validateNumeric(m.combat.tiebreak, sub.data, m.settings)) {
          issue(['combat', 'tiebreak'], `${t.id}: ${err}`);
        }
      }
    });

    // Espaços, itens e condições.
    const slotIds = new Set(m.slots.map((x) => x.id));
    const typeIds = new Set(m.actorTypes.map((x) => x.id));
    const cfgOf = (typeId: string): SystemConfig | null => {
      const t = m.actorTypes.find((x) => x.id === typeId);
      if (!t) return null;
      const fields = m.customizableFields
        ? m.fields
        : t.fields.map((k) => m.fields.find((f) => f.key === k));
      return fields.some((f) => !f) ? null : { fields: fields as FieldDef[] };
    };
    m.itemTypes.forEach((it, ii) => {
      const where = (...rest: PropertyKey[]) => ['itemTypes', ii, ...rest];
      it.fields.forEach((k, i) => {
        if (!fieldKeys.has(k)) issue(where('fields', i), `Campo desconhecido '${k}'`);
      });
      it.slots.forEach((k, i) => {
        if (!slotIds.has(k)) issue(where('slots', i), `Espaço desconhecido '${k}'`);
      });
      it.actorTypes.forEach((k, i) => {
        if (!typeIds.has(k)) issue(where('actorTypes', i), `Tipo de ator desconhecido '${k}'`);
      });
      const itemFields = it.fields.map((k) => m.fields.find((f) => f.key === k));
      if (itemFields.some((f) => !f)) return;
      const item = { fields: itemFields as FieldDef[] };
      const holders = it.actorTypes.length > 0 ? it.actorTypes : [...typeIds];
      for (const typeId of holders) {
        const cfg = cfgOf(typeId);
        if (!cfg) continue;
        it.modifiers.forEach((mod, mi) => {
          for (const err of validateModifier(mod, cfg, m.settings, item)) {
            issue(where('modifiers', mi), `${typeId}: ${err}`);
          }
        });
        it.actions.forEach((id, ai) => {
          const action = m.actions.find((a) => a.id === id);
          if (!action) {
            issue(where('actions', ai), `Ação desconhecida '${id}'`);
            return;
          }
          for (const err of validateAction(action, cfg, m.settings, { item })) {
            issue(where('actions', ai), `${typeId}/${id}: ${err}`);
          }
        });
      }
    });
    // Condições valem para qualquer tipo: os caminhos são conferidos no catálogo.
    m.conditions.forEach((c, ci) => {
      c.modifiers.forEach((mod, mi) => {
        for (const err of validateModifier(mod, { fields: m.fields }, m.settings)) {
          issue(['conditions', ci, 'modifiers', mi], err);
        }
      });
    });
    // Automações: ação conhecida e válida em cada tipo a que se aplica.
    m.automations.forEach((au, ai) => {
      const where = ['automations', ai];
      const action = m.actions.find((a) => a.id === au.action);
      if (!action) {
        issue([...where, 'action'], `Ação desconhecida '${au.action}'`);
        return;
      }
      if (action.steps.some((st) => st.type === 'consume')) {
        issue([...where, 'action'], `${au.action}: automação não pode usar 'consume'`);
      }
      const types = au.actorTypes ?? [...typeIds];
      for (const typeId of types) {
        if (!typeIds.has(typeId)) {
          issue([...where, 'actorTypes'], `Tipo de ator desconhecido '${typeId}'`);
          continue;
        }
        const cfg = cfgOf(typeId);
        if (!cfg) continue;
        for (const err of validateAction(action, cfg, m.settings)) {
          issue([...where, 'action'], `${typeId}/${au.action}: ${err}`);
        }
        if (au.if) {
          for (const err of validateNumeric(au.if, cfg, m.settings)) {
            issue([...where, 'if'], `${typeId}: ${err}`);
          }
        }
      }
    });
    // `consume` só faz sentido em ação de item.
    const itemActions = new Set(m.itemTypes.flatMap((it) => it.actions));
    m.actions.forEach((a, ai) => {
      if (!itemActions.has(a.id) && a.steps.some((st) => st.type === 'consume')) {
        issue(['actions', ai], `${a.id}: 'consume' só pode ser usado em ações de item`);
      }
    });
  });
export type SystemManifest = z.output<typeof SystemManifestSchema>;

function layoutRefs(layout: SheetLayout | undefined): { fields: string[]; actions: string[] } {
  const fields: string[] = [];
  const actions: string[] = [];
  for (const tab of layout?.tabs ?? []) {
    for (const g of tab.groups) {
      for (const e of g.entries) {
        if (typeof e === 'string') fields.push(e);
        else if ('field' in e) {
          fields.push(e.field);
          if (e.sub) fields.push(e.sub);
          if (e.toggle) fields.push(e.toggle);
          if (e.roll) actions.push(e.roll);
        } else actions.push(e.action);
      }
    }
  }
  return { fields, actions };
}

/** Contexto extra de uma ação: item que a dispara, valor de dano/cura. */
export interface ActionContext {
  /** Campos do item (ações de item). */
  item?: { fields: FieldDef[] };
  /** `_amount` disponível (dano e cura). */
  amount?: boolean;
}

/**
 * Caminhos que uma ação pode ler: `numeric` entra em fórmulas; `text` só em
 * rolagens (campos de texto com expressão de dados).
 */
function actionScope(
  cfg: SystemConfig,
  settings: SettingDef[],
  ctx: ActionContext = {},
): { numeric: Set<string>; text: Set<string> } {
  const numeric = new Set<string>(['_roll']);
  const text = new Set<string>();
  const add = (paths: Map<string, { kind: string }>, prefix: string) => {
    for (const [path, info] of paths) {
      (info.kind === 'string' ? text : numeric).add(prefix + path);
    }
  };
  add(sheetPaths(cfg), '');
  if (ctx.item) add(sheetPaths(ctx.item), '_item.');
  if (ctx.amount) numeric.add('_amount');
  for (const s of settings) (s.type === 'text' ? text : numeric).add(`_cfg.${s.key}`);
  return { numeric, text };
}

function checkFormulaIn(src: string, scope: Set<string>): string | null {
  try {
    const unknown = formulaDependencies(parseFormula(src)).find((d) => !scope.has(d));
    return unknown ? `referência desconhecida '${unknown}'` : null;
  } catch (err) {
    return (err as Error).message;
  }
}

/** Erros de uma expressão de dados com `@campo` (iniciativa, rolagens). */
export function validateDice(
  formula: string,
  cfg: SystemConfig,
  settings: SettingDef[],
  ctx: ActionContext = {},
): string[] {
  const { numeric, text } = actionScope(cfg, settings, ctx);
  const errors: string[] = [];
  for (const ref of diceRefs(formula)) {
    if (!numeric.has(ref) && !text.has(ref)) errors.push(`referência desconhecida '@${ref}'`);
  }
  try {
    parseDice(substituteDiceRefs(formula, () => 1));
  } catch (err) {
    errors.push((err as Error).message);
  }
  return errors;
}

/** Erros de uma fórmula numérica (sem dados) no escopo de um tipo de ator. */
export function validateNumeric(
  formula: string,
  cfg: SystemConfig,
  settings: SettingDef[],
  ctx: ActionContext = {},
): string[] {
  const err = checkFormulaIn(formula.replace(/@/g, ''), actionScope(cfg, settings, ctx).numeric);
  return err ? [err] : [];
}

/** Erros de um modificador no contexto de um tipo de ator (e do item, se houver). */
export function validateModifier(
  mod: ModifierDef,
  cfg: SystemConfig,
  settings: SettingDef[],
  item?: { fields: FieldDef[] },
): string[] {
  const errors: string[] = [];
  const problem = modifierTargetProblem(cfg, mod.path);
  if (problem) errors.push(problem);
  const { numeric } = actionScope(cfg, settings, { item });
  numeric.delete('_roll');
  const err = checkFormulaIn(mod.value, numeric);
  if (err) errors.push(err);
  return errors;
}

/** Erros de uma ação no contexto de um tipo de ator (vazio = válida). */
export function validateAction(
  action: ActionDef,
  cfg: SystemConfig,
  settings: SettingDef[],
  ctx: ActionContext = {},
): string[] {
  const errors: string[] = [];
  const { numeric: scope, text: textScope } = actionScope(cfg, settings, ctx);
  const paths = sheetPaths(cfg);
  const checkFormula = (src: string, what: string) => {
    try {
      const unknown = formulaDependencies(parseFormula(src)).find((d) => !scope.has(d));
      if (unknown) errors.push(`${what}: referência desconhecida '${unknown}'`);
    } catch (err) {
      errors.push(`${what}: ${(err as Error).message}`);
    }
  };
  action.steps.forEach((step, i) => {
    const where = `passo ${i + 1}`;
    if (step.type === 'roll') {
      for (const ref of diceRefs(step.formula)) {
        if (!scope.has(ref) && !textScope.has(ref)) {
          errors.push(`${where}: referência desconhecida '@${ref}'`);
        }
      }
      try {
        parseDice(substituteDiceRefs(step.formula, () => 1));
      } catch (err) {
        errors.push(`${where}: ${(err as Error).message}`);
      }
    } else if (step.type === 'modify') {
      const info = paths.get(step.path);
      if (!info || info.kind !== 'number' || info.derived) {
        errors.push(`${where}: '${step.path}' não é um valor numérico editável`);
      }
      checkFormula(step.value, where);
      if (step.min) checkFormula(step.min, `${where} (mínimo)`);
      if (step.max) checkFormula(step.max, `${where} (máximo)`);
    } else if (step.type === 'consume') {
      if (!ctx.item) errors.push(`${where}: 'consume' só existe em ações de item`);
      checkFormula(step.amount, where);
    }
  });
  return errors;
}

// ---------- Referências em expressões de dados ----------

const DICE_REF_RE = /@([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)/g;

/** Caminhos `@x.y` usados numa expressão de dados. */
export function diceRefs(expression: string): string[] {
  return [...new Set([...expression.matchAll(DICE_REF_RE)].map((m) => m[1]!))];
}

export class UnknownRefError extends Error {
  constructor(public readonly ref: string) {
    super(`Referência desconhecida '@${ref}'`);
    this.name = 'UnknownRefError';
  }
}

/**
 * Troca `@campo` pelo valor: inteiros não negativos entram puros (servem
 * como faces, `1d@dado`), os demais entre parênteses (`1d20 + (-1)`).
 *
 * Um texto (campo de dano `1d6+2`) entra entre parênteses se for uma
 * expressão de dados sem `@` dentro (não há substituição recursiva).
 */
export function substituteDiceRefs(
  expression: string,
  resolve: (path: string) => number | string | undefined,
): string {
  return expression.replace(DICE_REF_RE, (_m, path: string) => {
    const v = resolve(path);
    if (typeof v === 'string') {
      const text = v.trim();
      if (!text) throw new DiceTextError(path, 'está vazio');
      if (text.includes('@')) throw new DiceTextError(path, 'não pode conter @');
      try {
        parseDice(text);
      } catch (err) {
        throw new DiceTextError(path, (err as Error).message);
      }
      return `(${text})`;
    }
    if (v === undefined || !Number.isFinite(v)) throw new UnknownRefError(path);
    return Number.isInteger(v) && v >= 0 ? String(v) : `(${v})`;
  });
}

/** Campo de texto usado numa rolagem que não é uma expressão de dados válida. */
export class DiceTextError extends Error {
  constructor(
    public readonly ref: string,
    reason: string,
  ) {
    super(`'@${ref}' ${reason}`);
    this.name = 'DiceTextError';
  }
}

/** Troca `{caminho}` num texto pelo valor (ou deixa como está se não existir). */
export function interpolate(
  text: string,
  resolve: (path: string) => SheetValue | undefined,
): string {
  return text.replace(/\{([A-Za-z_@][A-Za-z0-9_.]*)\}/g, (m, path: string) => {
    const v = resolve(path);
    return v === undefined ? m : String(v);
  });
}

// ---------- Compatibilidade (RN-025) ----------

/** O sistema roda nesta versão do núcleo? Mesma major e núcleo >= mínimo. */
export function isPlatformCompatible(minPlatformVersion: string, core = CORE_VERSION): boolean {
  const min = parseVersion(minPlatformVersion);
  const cur = parseVersion(core);
  if (!min || !cur) return false;
  return min[0] === cur[0] && compareVersions(cur, min) >= 0;
}

/**
 * Uma campanha criada com a versão `from` pode usar a `to` instalada sem
 * confirmação do mestre? Só se for a mesma major (ou mesma minor em 0.x).
 */
export function isSafeUpgrade(from: string, to: string): boolean {
  const a = parseVersion(from);
  const b = parseVersion(to);
  if (!a || !b) return false;
  if (compareVersions(b, a) < 0) return false;
  return a[0] === b[0] && (a[0] > 0 || a[1] === b[1]);
}

// ---------- Sistema resolvido para uma campanha ----------

export interface ActorTypeView {
  id: string;
  label: Localized;
  fields: FieldDef[];
  sheet: SheetLayout | null;
  actions: ActionDef[];
  defaultLink: boolean;
  defaultOwnership: OwnershipLevel;
  playerCreatable: boolean;
  tokenVision: { enabled: boolean; range: number | null } | null;
  /** Expressão de iniciativa (RN-060); null = o sistema não define. */
  initiative: string | null;
  /** Ações de dano e cura (RN-066); null = não se aplica a este tipo. */
  damage: ActionDef | null;
  healing: ActionDef | null;
}

/** Tipo de item como a mesa o usa (campos resolvidos, ações expandidas). */
export interface ItemTypeView {
  id: string;
  label: Localized;
  icon: string | null;
  fields: FieldDef[];
  actorTypes: string[];
  stackable: boolean;
  deleteWhenEmpty: boolean;
  slots: string[];
  passive: boolean;
  modifiers: ModifierDef[];
  actions: ActionDef[];
}

export type SystemStatus = 'ok' | 'invalid' | 'incompatible' | 'missing-dependency';

/** Resumo de um sistema instalado (lista de sistemas). */
export interface SystemSummaryDto {
  id: string;
  name: Localized;
  description: Localized | null;
  author: string | null;
  version: string | null;
  minPlatformVersion: string | null;
  license: string | null;
  attribution: string | null;
  status: SystemStatus;
  errors: string[];
  actorTypes: { id: string; label: Localized }[];
}

/** O que a mesa recebe sobre o sistema da campanha. */
export interface SystemStateDto {
  systemId: string;
  name: Localized;
  /** Versão instalada; null se o sistema não está disponível nesta instalação. */
  systemVersion: string | null;
  available: boolean;
  customizable: boolean;
  /** Campos definidos pelo mestre (sistemas personalizáveis). */
  customFields: FieldDef[] | null;
  actorTypes: ActorTypeView[];
  itemTypes: ItemTypeView[];
  slots: SlotDef[];
  conditions: ConditionDef[];
  /** Desempate da iniciativa (fórmula numérica), se houver. */
  tiebreak: string | null;
  settingsDef: SettingDef[];
  settings: Record<string, SheetValue>;
  /** Versão da configuração da campanha (escrita otimista). */
  version: number;
  /** A versão instalada é incompatível com a que a campanha usava (RN-025). */
  upgradeRequired: { from: string; to: string } | null;
}

/** Personalização guardada por campanha e sistema. */
export interface CampaignSystemConfig {
  fields?: FieldDef[];
  settings?: Record<string, SheetValue>;
}

/** Junta manifesto e personalização da campanha no que a ficha usa. */
export function resolveSystem(
  m: SystemManifest,
  custom: CampaignSystemConfig | null,
): {
  actorTypes: ActorTypeView[];
  itemTypes: ItemTypeView[];
  settings: Record<string, SheetValue>;
  customFields: FieldDef[] | null;
} {
  const customFields = m.customizableFields ? (custom?.fields ?? m.fields) : null;
  const settings: Record<string, SheetValue> = {};
  for (const s of m.settings) {
    const v = custom?.settings?.[s.key];
    settings[s.key] = typeof v === s.type ? v! : s.default;
  }
  // Em sistemas personalizáveis, dano/cura só valem se os campos do mestre ainda servem.
  const amountAction = (id: string | undefined): ActionDef | null => {
    const action = m.actions.find((a) => a.id === id);
    if (!action) return null;
    if (customFields) {
      const errors = validateAction(action, { fields: customFields }, m.settings, { amount: true });
      if (errors.length) return null;
    }
    return action;
  };
  const actorTypes = m.actorTypes.map((t): ActorTypeView => {
    const refs = layoutRefs(t.sheet);
    const actionIds = new Set([...refs.actions, ...t.actions]);
    return {
      id: t.id,
      label: t.label,
      fields: customFields ?? t.fields.map((k) => m.fields.find((f) => f.key === k)!),
      sheet: m.customizableFields ? null : (t.sheet ?? null),
      actions: m.actions.filter((a) => actionIds.has(a.id)),
      defaultLink: t.defaultLink,
      defaultOwnership: t.defaultOwnership,
      playerCreatable: t.playerCreatable,
      tokenVision: t.tokenVision ?? null,
      initiative: t.initiative ?? m.combat?.initiative ?? null,
      damage: amountAction(t.damage),
      healing: amountAction(t.healing),
    };
  });
  const itemTypes = m.itemTypes.map((it): ItemTypeView => ({
    id: it.id,
    label: it.label,
    icon: it.icon ?? null,
    fields: it.fields.map((k) => m.fields.find((f) => f.key === k)!),
    actorTypes: it.actorTypes,
    stackable: it.stackable,
    deleteWhenEmpty: it.deleteWhenEmpty,
    slots: it.slots,
    passive: it.passive,
    modifiers: it.modifiers,
    actions: it.actions.map((id) => m.actions.find((a) => a.id === id)!),
  }));
  return { actorTypes, itemTypes, settings, customFields };
}

/** Recorta a visão de um tipo para jogadores: sem campos só do mestre. */
export function actorTypeForPlayer(t: ActorTypeView): ActorTypeView {
  return { ...t, fields: t.fields.filter((f) => f.visibility !== 'gm') };
}

/** Recorta um tipo de item para jogadores: sem campos só do mestre. */
export function itemTypeForPlayer(t: ItemTypeView): ItemTypeView {
  return { ...t, fields: t.fields.filter((f) => f.visibility !== 'gm') };
}
