/**
 * Atores (spec-review §1/§2, RN-030..038): entidade persistente da campanha,
 * independente dos tokens. Token vinculado lê e escreve no ator; token não
 * vinculado guarda um delta próprio sobre ele.
 */
import { z } from 'zod';
import { OWNERSHIP_LEVELS, type OwnershipLevel } from './roles.js';
import {
  MAX_TEXT_LENGTH,
  SystemConfigSchema,
  type SheetValue,
  type SheetValues,
  type SystemConfig,
} from './sheet.js';

const Id = z.number().int().positive();

/** Tipos de ator do sistema "Simples". Sistemas do M3 declaram os seus. */
export const ACTOR_TYPES = ['pc', 'npc'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

const LEVELS = Object.keys(OWNERSHIP_LEVELS) as [OwnershipLevel, ...OwnershipLevel[]];
export const OwnershipLevelSchema = z.enum(LEVELS);

export interface ActorDto {
  id: number;
  campaignId: number;
  name: string;
  type: string;
  imageAssetId: number | null;
  imageUrl: string | null;
  /** Posse efetiva de quem recebe este DTO. */
  myLevel: OwnershipLevel;
  /** Só o mestre recebe a configuração de posse. */
  defaultOwnership: OwnershipLevel | null;
  ownership: Record<string, OwnershipLevel> | null;
  /** Valores visíveis para quem recebe (com derivados já calculados). */
  values: SheetValues;
  errors: Record<string, string>;
  createdBy: number | null;
  version: number;
}

export const CreateActorSchema = z.object({
  name: z.string().trim().min(1).max(100),
  type: z.enum(ACTOR_TYPES).default('pc'),
  imageAssetId: Id.nullable().default(null),
});
export type CreateActorInput = z.input<typeof CreateActorSchema>;

export const ActorPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    imageAssetId: Id.nullable(),
    // Só o mestre:
    type: z.enum(ACTOR_TYPES),
    defaultOwnership: OwnershipLevelSchema,
    /** userId -> nível. Ausente = usa o padrão. */
    ownership: z.record(z.string().regex(/^\d+$/), OwnershipLevelSchema),
  })
  .partial();
export type ActorPatch = z.infer<typeof ActorPatchSchema>;

/** Campos que um dono (não mestre) pode alterar no ator. */
export const OWNER_ACTOR_FIELDS = ['name', 'imageAssetId'] as const;

export const UpdateActorSchema = z.object({
  id: Id,
  version: z.number().int().positive(),
  patch: ActorPatchSchema,
});

/**
 * Edição de valores da ficha. Sem `version`: as alterações são mescladas campo
 * a campo no servidor, então duas pessoas mexendo em campos diferentes não
 * conflitam. `tokenId` edita o delta de um token não vinculado (`null` volta a
 * usar o valor do ator).
 */
export const SheetUpdateSchema = z
  .object({
    actorId: Id.optional(),
    tokenId: Id.optional(),
    changes: z
      .record(
        z.string().max(80),
        z.union([z.number(), z.string().max(MAX_TEXT_LENGTH), z.boolean(), z.null()]),
      )
      .refine((c) => Object.keys(c).length > 0 && Object.keys(c).length <= 50, {
        message: 'Envie de 1 a 50 alterações',
      }),
  })
  .refine((v) => (v.actorId === undefined) !== (v.tokenId === undefined), {
    message: 'Informe actorId ou tokenId',
  });
export type SheetUpdateInput = z.input<typeof SheetUpdateSchema>;

/** Duplicação com escolha do que copiar (RN-038). */
export const DuplicateActorSchema = z.object({
  id: Id,
  name: z.string().trim().min(1).max(100).optional(),
  include: z
    .object({
      values: z.boolean().default(true),
      image: z.boolean().default(true),
      ownership: z.boolean().default(false),
    })
    .default({ values: true, image: true, ownership: false }),
});
export type DuplicateActorInput = z.input<typeof DuplicateActorSchema>;

export const ActorHistorySchema = z
  .object({
    actorId: Id.optional(),
    tokenId: Id.optional(),
    beforeId: Id.optional(),
    limit: z.number().int().min(1).max(100).default(30),
  })
  .refine((v) => (v.actorId === undefined) !== (v.tokenId === undefined), {
    message: 'Informe actorId ou tokenId',
  });

export interface ChangeDto {
  path: string;
  from: SheetValue | null;
  to: SheetValue | null;
}

/** Entrada do histórico de alterações (RN-036). */
export interface ChangeLogEntryDto {
  id: number;
  entity: 'actor' | 'token';
  entityId: number;
  userId: number;
  userName: string;
  changes: ChangeDto[];
  createdAt: string;
}

export interface SystemStateDto {
  systemId: string;
  config: SystemConfig;
  version: number;
}

export const UpdateSystemSchema = z.object({
  version: z.number().int().positive(),
  config: SystemConfigSchema,
});
