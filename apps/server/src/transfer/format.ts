/**
 * Formato do zip de campanha (RN-120..122), versão 1. Cada arquivo JSON é
 * validado na importação; ids são só referências internas do arquivo e são
 * todos trocados por ids novos.
 */
import {
  CAMPAIGN_EXPORT_FORMAT,
  CAMPAIGN_ROLES,
  COMPENDIUM_SCOPES,
  DOC_KINDS,
  DOC_VISIBILITIES,
  DOOR_STATES,
  EFFECT_UNITS,
  ENTRY_KINDS,
  EntryContentSchema,
  FogOpSchema,
  MACRO_KINDS,
  MAX_MACRO_SCRIPT,
  MESSAGE_VISIBILITIES,
  MacroStepSchema,
  ModifierDefSchema,
  OWNERSHIP_LEVELS,
  SCENE_MOVEMENT,
  SceneVisionSchema,
  SessionInfoSchema,
  TOKEN_DISPLAYS,
  TOKEN_LAYERS,
  SCENE_KINDS,
  SCENE_MOODS,
  TABLE_BACKGROUNDS,
  TOKEN_KINDS,
  TokenLightSchema,
  TokenVisionSchema,
  WALL_DOORS,
  type OwnershipLevel,
} from '@vttrpg/shared';
import { z } from 'zod';

const Id = z.number().int().positive();
const Ref = Id.nullable();
const Num = z.number().finite();
const Str = (max: number) => z.string().max(max);
const Values = z.record(z.string().max(80), z.union([Num, Str(10_000), z.boolean()]));
const NullableValues = z.record(
  z.string().max(80),
  z.union([Num, Str(10_000), z.boolean(), z.null()]),
);
const Color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const Key = z.string().max(64);
const LEVELS = Object.keys(OWNERSHIP_LEVELS) as [OwnershipLevel, ...OwnershipLevel[]];

export const ManifestSchema = z.object({
  format: z.literal(CAMPAIGN_EXPORT_FORMAT),
  formatVersion: z.number().int(),
  coreVersion: z.string().max(32),
  exportedAt: z.string().max(40),
  system: z.object({ id: z.string().max(64), version: z.string().max(32).nullable() }),
  counts: z.record(z.string(), z.number().int().min(0)),
  /** Reservado para módulos (M7). */
  /** Módulos ativos na origem (id e versão), só informativo. */
  modules: z
    .array(z.object({ id: z.string().max(64), version: z.string().max(32) }))
    .max(100)
    .default([]),
});
export type ExportManifest = z.infer<typeof ManifestSchema>;

export const CampaignFileSchema = z.object({
  name: Str(120).min(1),
  description: z.string().max(10_000).nullable(),
  systemId: z.string().max(64),
  systemVersion: z.string().max(32).nullable(),
  settings: z.record(z.string(), z.unknown()),
  activeSceneId: Ref,
  systemConfigs: z
    .array(z.object({ systemId: z.string().max(64), config: z.record(z.string(), z.unknown()) }))
    .max(50),
});

export const MemberSchema = z.object({ ref: Id, name: Str(100), role: z.enum(CAMPAIGN_ROLES) });

export const AssetSchema = z.object({
  id: Id,
  file: z.string().regex(/^assets\/\d{1,15}\.(png|jpg|webp|gif)$/),
  name: Str(255),
});

export const SceneSchema = z.object({
  id: Id,
  name: Str(120),
  // Pacotes antigos não têm o modo teatro.
  kind: z.enum(SCENE_KINDS).default('map'),
  sort: z.number().int().min(0),
  width: z.number().int().min(1).max(100_000),
  height: z.number().int().min(1).max(100_000),
  gridSize: z.number().int().min(1).max(1000),
  gridType: z.enum(['square', 'none']),
  gridColor: Color,
  gridDistance: Num,
  gridUnits: Str(16),
  // Pacotes antigos não têm o deslocamento do mapa.
  mapOffsetX: Num.default(0),
  mapOffsetY: Num.default(0),
  backgroundColor: Color,
  background: z.enum(TABLE_BACKGROUNDS).nullable().default(null),
  mood: z.enum(SCENE_MOODS).default('none'),
  fog: z.object({ enabled: z.boolean(), ops: z.array(FogOpSchema).max(5000) }),
  vision: SceneVisionSchema,
  movement: z.enum(SCENE_MOVEMENT),
  floors: z
    .array(z.object({ id: Id, name: Str(60), sort: z.number().int().min(0), mapAssetId: Ref }))
    .min(1)
    .max(20),
  walls: z
    .array(
      z.object({
        floorId: Id,
        x1: Num,
        y1: Num,
        x2: Num,
        y2: Num,
        sight: z.boolean(),
        move: z.boolean(),
        door: z.enum(WALL_DOORS),
        doorState: z.enum(DOOR_STATES),
      }),
    )
    .max(20_000),
  lights: z
    .array(
      z.object({
        floorId: Id,
        x: Num,
        y: Num,
        bright: Num,
        dim: Num,
        color: Color,
        alpha: Num,
        enabled: z.boolean(),
      }),
    )
    .max(5000),
  tokens: z
    .array(
      z.object({
        id: Id,
        floorId: Id,
        kind: z.enum(TOKEN_KINDS).default('token'),
        name: Str(100),
        imageAssetId: Ref,
        x: Num,
        y: Num,
        width: Num,
        height: Num,
        layer: z.enum(TOKEN_LAYERS),
        color: Color,
        actorId: Ref,
        actorLink: z.boolean(),
        delta: NullableValues,
        bar1: Key.nullable(),
        bar2: Key.nullable(),
        vision: TokenVisionSchema,
        light: TokenLightSchema.nullable(),
        displayName: z.enum(TOKEN_DISPLAYS),
        displayBars: z.enum(TOKEN_DISPLAYS),
        displayEffects: z.enum(TOKEN_DISPLAYS),
      }),
    )
    .max(10_000),
  combat: z
    .object({
      started: z.boolean(),
      round: z.number().int().min(0),
      activeCombatantId: Ref,
      highRound: z.number().int(),
      highOrdinal: z.number().int(),
      combatants: z
        .array(
          z.object({
            id: Id,
            tokenId: Id,
            initiative: Num.nullable(),
            tiebreak: Num.nullable(),
            hidden: z.boolean(),
            defeated: z.boolean(),
            sort: z.number().int(),
          }),
        )
        .max(500),
    })
    .nullable(),
});
export type SceneFile = z.infer<typeof SceneSchema>;

export const ActorSchema = z.object({
  id: Id,
  name: Str(100),
  type: Key,
  imageAssetId: Ref,
  defaultOwnership: z.enum(LEVELS),
  data: Values,
  source: z
    .object({ ref: Str(200), hash: Str(64), label: Str(200), importedAt: Str(40) })
    .nullable(),
  /** Posse por participante (referência a members.json). */
  ownership: z.array(z.object({ memberRef: Id, level: z.enum(LEVELS) })).max(100),
  items: z
    .array(
      z.object({
        type: Key,
        name: Str(100),
        imageAssetId: Ref,
        data: Values,
        quantity: z.number().int().min(0),
        slot: Key.nullable(),
        sort: z.number().int(),
      }),
    )
    .max(500),
});

export const EffectSchema = z.object({
  actorId: Id,
  tokenId: Ref,
  conditionId: Key.nullable(),
  name: Str(60),
  icon: Str(16),
  modifiers: z.array(ModifierDefSchema).max(20),
  unit: z.enum(EFFECT_UNITS),
  remaining: z.number().int().nullable(),
  expiresAt: Str(40).nullable(),
  /** Cena do combate em que foi aplicado (o combate é recriado com ela). */
  combatSceneId: Ref,
  anchorCombatantId: Ref,
  appliedRound: z.number().int().nullable(),
  appliedTurnId: Ref,
  hidden: z.boolean(),
});

export const CompendiumSchema = z.object({
  scope: z.enum(COMPENDIUM_SCOPES),
  name: Str(100),
  description: z.string().max(1000).nullable(),
  systemId: z.string().max(64).nullable(),
  playerVisible: z.boolean(),
  entries: z
    .array(
      z.object({
        kind: z.enum(ENTRY_KINDS),
        name: Str(100),
        folder: Str(60).nullable(),
        imageAssetId: Ref,
        content: EntryContentSchema,
        sort: z.number().int(),
      }),
    )
    .max(10_000),
});

export const DocumentSchema = z.object({
  id: Id,
  kind: z.enum(DOC_KINDS),
  folder: Str(60),
  title: Str(150),
  content: z.string().max(200_000),
  visibility: z.enum(DOC_VISIBILITIES),
  session: SessionInfoSchema.nullable(),
  sort: z.number().int(),
  sharedWith: z.array(Id).max(50),
  versions: z
    .array(
      z.object({
        n: z.number().int().min(1),
        title: Str(150),
        content: z.string().max(200_000),
        session: SessionInfoSchema.nullable(),
        createdAt: Str(40),
      }),
    )
    .max(100),
});

export const ChatSchema = z.object({
  authorRef: Id.nullable(),
  authorName: Str(100),
  kind: z.enum(['text', 'roll']),
  text: z.string().max(10_000).nullable(),
  roll: z.unknown().nullable(),
  visibility: z.enum(MESSAGE_VISIBILITIES),
  createdAt: Str(40),
});

/** Módulos da campanha: entram desativados, aguardando nova aprovação do mestre. */
export const ModuleFileSchema = z.object({
  id: Key,
  version: Str(32),
  settings: z.record(z.string().max(64), z.union([Str(2000), Num, z.boolean()])),
  store: z.array(z.object({ key: Str(100), value: z.unknown() })).max(1000),
});

export const MacroFileSchema = z.object({
  ownerRef: Id.nullable(),
  name: Str(60).min(1),
  icon: Str(8).min(1),
  kind: z.enum(MACRO_KINDS),
  steps: z.array(MacroStepSchema).max(20),
  script: z.string().max(MAX_MACRO_SCRIPT),
  shared: z.boolean(),
});

/** Arquivos JSON do zip e o schema de cada um. */
export const FILES = {
  'campaign.json': CampaignFileSchema,
  'members.json': z.array(MemberSchema).max(500),
  'assets.json': z.array(AssetSchema).max(20_000),
  'scenes.json': z.array(SceneSchema).max(500),
  'actors.json': z.array(ActorSchema).max(10_000),
  'effects.json': z.array(EffectSchema).max(20_000),
  'compendiums.json': z.array(CompendiumSchema).max(200),
  'documents.json': z.array(DocumentSchema).max(10_000),
  'chat.json': z.array(ChatSchema).max(100_000),
  'modules.json': z.array(ModuleFileSchema).max(100),
  'macros.json': z.array(MacroFileSchema).max(2000),
} as const;

export type FileName = keyof typeof FILES;
export type FileData = { [K in FileName]: z.infer<(typeof FILES)[K]> };

/** Arquivos que precisam estar no zip (chat é opcional). */
export const REQUIRED_FILES: FileName[] = [
  'campaign.json',
  'members.json',
  'assets.json',
  'scenes.json',
  'actors.json',
  'effects.json',
  'compendiums.json',
  'documents.json',
];
