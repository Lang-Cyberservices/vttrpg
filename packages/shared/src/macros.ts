/**
 * Macros (RN-100..103): ações reutilizáveis com o contexto do token ou ator
 * selecionado, do combatente ativo e da campanha. Passos declarativos para
 * todos; script (QuickJS no servidor) para o mestre, ou para jogadores se a
 * campanha permitir. Tudo roda com as permissões de quem executa.
 */
import { z } from 'zod';
import { EFFECT_UNITS } from './combat.js';
import { FieldKeySchema } from './sheet.js';

const Id = z.number().int().positive();
const Formula = z.string().trim().min(1).max(500);
const Text = z.string().trim().min(1).max(2000);

/**
 * Passos de uma macro, em ordem. `_roll` é o total da última rolagem, usável
 * nas fórmulas seguintes; `{name}` nas mensagens é o nome do token ou ator.
 * - action: roda uma ação do sistema na ficha do contexto;
 * - roll: rola uma expressão (com `@campo` da ficha do contexto);
 * - message: escreve no chat;
 * - modify: altera um campo da ficha (só onde quem executa pode escrever);
 * - damage / heal: aplica no token do contexto pela regra do sistema;
 * - consume: gasta unidades de um item do ator pelo nome;
 * - condition: aplica uma condição do sistema.
 */
export const MacroStepSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('action'), actionId: FieldKeySchema }),
  z.object({ type: z.literal('roll'), formula: Formula, label: z.string().max(200).optional() }),
  z.object({ type: z.literal('message'), text: Text }),
  z.object({
    type: z.literal('modify'),
    path: z.string().min(1).max(80),
    op: z.enum(['add', 'sub', 'set']),
    value: Formula,
  }),
  z.object({ type: z.literal('damage'), amount: Formula, half: z.boolean().default(false) }),
  z.object({ type: z.literal('heal'), amount: Formula }),
  z.object({
    type: z.literal('consume'),
    item: z.string().trim().min(1).max(100),
    amount: z.number().int().min(1).max(1000).default(1),
  }),
  z.object({
    type: z.literal('condition'),
    conditionId: FieldKeySchema,
    unit: z.enum(EFFECT_UNITS).default('unlimited'),
    amount: z.number().int().min(1).max(100_000).optional(),
  }),
]);
export type MacroStep = z.infer<typeof MacroStepSchema>;
export type MacroStepInput = z.input<typeof MacroStepSchema>;

export const MACRO_KINDS = ['steps', 'script'] as const;
export type MacroKind = (typeof MACRO_KINDS)[number];

/** Tamanho máximo do script de uma macro. */
export const MAX_MACRO_SCRIPT = 20_000;

const MacroFieldsSchema = z.object({
  name: z.string().trim().min(1).max(60),
  icon: z.string().trim().min(1).max(8).default('⚡'),
  kind: z.enum(MACRO_KINDS),
  steps: z.array(MacroStepSchema).max(20).default([]),
  script: z.string().max(MAX_MACRO_SCRIPT).default(''),
  /** Outros participantes podem ver e usar (só o dono e o mestre editam). */
  shared: z.boolean().default(false),
});

function checkKind(m: { kind: MacroKind; steps: unknown[]; script: string }, ctx: z.RefinementCtx) {
  if (m.kind === 'steps' && m.steps.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['steps'], message: 'A macro precisa de um passo' });
  }
  if (m.kind === 'script' && !m.script.trim()) {
    ctx.addIssue({ code: 'custom', path: ['script'], message: 'A macro precisa de um script' });
  }
}

export const CreateMacroSchema = MacroFieldsSchema.superRefine(checkKind);
export type CreateMacroInput = z.input<typeof CreateMacroSchema>;

export const UpdateMacroSchema = z.object({
  id: Id,
  version: z.number().int().min(1),
  // Sem os padrões da criação: um campo ausente no patch fica como está.
  patch: z
    .object({
      name: z.string().trim().min(1).max(60),
      icon: z.string().trim().min(1).max(8),
      kind: z.enum(MACRO_KINDS),
      steps: z.array(MacroStepSchema).max(20),
      script: z.string().max(MAX_MACRO_SCRIPT),
      shared: z.boolean(),
    })
    .partial(),
});

export const MacroIdSchema = z.object({ id: Id });

export const RunMacroSchema = z.object({
  id: Id,
  tokenId: Id.optional(),
  actorId: Id.optional(),
  locale: z.string().max(10).default('pt-BR'),
});
export type RunMacroInput = z.input<typeof RunMacroSchema>;

export const MACRO_SLOTS = 10;
export const MacroSlotSchema = z.object({
  slot: z
    .number()
    .int()
    .min(0)
    .max(MACRO_SLOTS - 1),
  macroId: Id.nullable(),
});

export interface MacroDto {
  id: number;
  ownerId: number;
  ownerName: string;
  name: string;
  icon: string;
  kind: MacroKind;
  steps: MacroStep[];
  script: string;
  shared: boolean;
  /** Quem recebe pode editar (dono ou mestre). */
  canEdit: boolean;
  version: number;
}

export interface MacroListDto {
  macros: MacroDto[];
  /** Atalhos de quem pediu: posição -> id da macro. */
  slots: (number | null)[];
  allowPlayerScripts: boolean;
}

export interface RunMacroResultDto {
  rolls: { label: string; total: number }[];
  /** Linhas escritas pelo script com `log()` (só para quem executou). */
  logs: string[];
}
