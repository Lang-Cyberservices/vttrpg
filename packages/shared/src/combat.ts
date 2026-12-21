/**
 * Inventário (RN-040..045), efeitos e condições (RN-064/RN-065), combate
 * (RN-060..063, RN-067) e dano (RN-066).
 */
import { z } from 'zod';
import { FieldKeySchema, MAX_TEXT_LENGTH, type SheetValues } from './sheet.js';
import { ModifierDefSchema, type ModifierDef } from './systems.js';

const Id = z.number().int().positive();
const Locale = z.string().max(10).default('pt-BR');

// ---------- Itens ----------

export interface ItemDto {
  id: number;
  actorId: number;
  type: string;
  name: string;
  imageAssetId: number | null;
  imageUrl: string | null;
  /** Campos do item visíveis para quem recebe. */
  data: SheetValues;
  quantity: number;
  /** Espaço em que está equipado; null = na mochila. */
  slot: string | null;
  sort: number;
  version: number;
}

const ItemValues = z
  .record(z.string().max(80), z.union([z.number(), z.string().max(MAX_TEXT_LENGTH), z.boolean()]))
  .refine((v) => Object.keys(v).length <= 50, { message: 'No máximo 50 campos' });

export const CreateItemSchema = z.object({
  actorId: Id,
  type: FieldKeySchema,
  name: z.string().trim().min(1).max(100),
  data: ItemValues.default({}),
  quantity: z.number().int().min(0).max(1_000_000).default(1),
  imageAssetId: Id.nullable().default(null),
});
export type CreateItemInput = z.input<typeof CreateItemSchema>;

export const UpdateItemSchema = z.object({
  id: Id,
  version: z.number().int().positive(),
  patch: z
    .object({
      name: z.string().trim().min(1).max(100),
      data: ItemValues,
      quantity: z.number().int().min(0).max(1_000_000),
      sort: z.number().int().min(0).max(100_000),
      imageAssetId: Id.nullable(),
    })
    .partial(),
});

/** Equipar num espaço (RN-043) ou guardar (`slot: null`). */
export const MoveItemSchema = z.object({
  id: Id,
  version: z.number().int().positive(),
  slot: FieldKeySchema.nullable(),
});

/** Usar uma ação do item (atacar, beber). `tokenId` age por um token não vinculado. */
export const UseItemSchema = z.object({
  id: Id,
  actionId: FieldKeySchema,
  tokenId: Id.optional(),
  visibility: z.enum(['public', 'gm', 'blind']).default('public'),
  locale: Locale,
});

// ---------- Efeitos e condições ----------

export const EFFECT_UNITS = ['rounds', 'turns', 'seconds', 'unlimited'] as const;
export type EffectUnit = (typeof EFFECT_UNITS)[number];

export interface EffectDto {
  id: number;
  actorId: number;
  /** Efeito de um token não vinculado; null = vale para o ator (e tokens vinculados). */
  tokenId: number | null;
  conditionId: string | null;
  name: string;
  icon: string;
  modifiers: ModifierDef[];
  unit: EffectUnit;
  /** Rodadas ou turnos que faltam; null para segundos e ilimitado. */
  remaining: number | null;
  /** Fim de um efeito em segundos (ISO). */
  expiresAt: string | null;
  /** Combate a que o efeito está preso (some quando ele acaba). */
  combatId: number | null;
  hidden: boolean;
  version: number;
}

/** O que aparece no token (RN-075): só ícone, nome e duração. */
export interface TokenEffectDto {
  id: number;
  name: string;
  icon: string;
  unit: EffectUnit;
  remaining: number | null;
}

export const AddEffectSchema = z
  .object({
    actorId: Id.optional(),
    tokenId: Id.optional(),
    /** Condição do sistema; sem ela, é um efeito livre (nome obrigatório). */
    conditionId: FieldKeySchema.optional(),
    name: z.string().trim().min(1).max(60).optional(),
    icon: z.string().trim().min(1).max(8).optional(),
    modifiers: z.array(ModifierDefSchema).max(10).default([]),
    unit: z.enum(EFFECT_UNITS).default('unlimited'),
    /** Quantidade de rodadas, turnos ou segundos. */
    amount: z.number().int().min(1).max(100_000).optional(),
    /** Só o mestre vê (só o mestre cria). */
    hidden: z.boolean().default(false),
  })
  .refine((v) => (v.actorId === undefined) !== (v.tokenId === undefined), {
    message: 'Informe actorId ou tokenId',
  })
  .refine((v) => v.conditionId !== undefined || v.name !== undefined, {
    message: 'Escolha uma condição ou dê um nome ao efeito',
  })
  .refine((v) => v.unit === 'unlimited' || v.amount !== undefined, {
    message: 'Informe a duração',
  });
export type AddEffectInput = z.input<typeof AddEffectSchema>;

// ---------- Combate ----------

export interface CombatantDto {
  id: number;
  tokenId: number;
  actorId: number | null;
  /** Vazio quando quem recebe não pode ver o nome do token. */
  name: string;
  imageUrl: string | null;
  initiative: number | null;
  hidden: boolean;
  defeated: boolean;
  /** Quem recebe pode agir por este combatente (rolar iniciativa, passar a vez). */
  canAct: boolean;
}

export interface CombatDto {
  id: number;
  sceneId: number;
  round: number;
  started: boolean;
  activeCombatantId: number | null;
  /** Já na ordem dos turnos. */
  combatants: CombatantDto[];
  version: number;
}

export const CombatSceneSchema = z.object({ sceneId: Id });

export const CombatAddSchema = z.object({
  sceneId: Id,
  tokenIds: z.array(Id).min(1).max(200),
});

export const CombatIdSchema = z.object({ combatId: Id });

/**
 * Avançar ou voltar o turno. `expected*` é o que o cliente via: se não bater,
 * alguém já mudou o turno (duplo clique, mestre e jogador ao mesmo tempo).
 */
export const CombatTurnSchema = z.object({
  combatId: Id,
  direction: z.enum(['next', 'prev']),
  expectedRound: z.number().int().min(0),
  expectedActiveId: Id.nullable(),
});

export const CombatantUpdateSchema = z.object({
  combatantId: Id,
  patch: z
    .object({
      initiative: z.number().finite().min(-1000).max(1000).nullable(),
      hidden: z.boolean(),
      defeated: z.boolean(),
    })
    .partial(),
});

export const CombatantRemoveSchema = z.object({ combatantId: Id });

export const RollInitiativeSchema = z.object({
  combatId: Id,
  /** ids: os escolhidos; npcs: quem nenhum jogador controla; all: todos sem iniciativa; mine: os meus. */
  which: z.enum(['ids', 'npcs', 'all', 'mine']),
  combatantIds: z.array(Id).max(200).default([]),
  /** Rolar de novo quem já tem iniciativa. */
  reroll: z.boolean().default(false),
  locale: Locale,
});

// ---------- Dano (RN-066) ----------

export const ApplyDamageSchema = z.object({
  tokenIds: z.array(Id).min(1).max(50),
  amount: z.number().int().min(0).max(100_000),
  kind: z.enum(['damage', 'healing']),
  /** Metade, arredondada para baixo (teste de resistência bem-sucedido). */
  half: z.boolean().default(false),
  locale: Locale,
});
export type ApplyDamageInput = z.input<typeof ApplyDamageSchema>;

export interface ApplyDamageResultDto {
  results: { tokenId: number; amount: number; ok: boolean; error?: string }[];
}
