/**
 * Protocolo de tempo real (Socket.IO).
 *
 * Toda intenção do cliente vai como evento com ack: `(payload, ack)`.
 * O ack devolve `{ ok: true, data }` ou `{ ok: false, error, message, current? }`.
 * O servidor valida, autoriza (RN-006), persiste e distribui (RN-067/RN-072).
 */
import { z } from 'zod';
import type { CampaignRole } from './roles.js';
import type { RollResult } from '@vttrpg/dice';
import type { ActorDto } from './actors.js';
import type { CombatDto, TokenEffectDto } from './combat.js';
import type { SystemStateDto } from './systems.js';
import type { DocumentSummaryDto } from './journal.js';
import { FieldKeySchema, type SheetView } from './sheet.js';
import {
  SCENE_MOVEMENT,
  SceneVisionSchema,
  TOKEN_DISPLAYS,
  TokenLightSchema,
  TokenVisionSchema,
  type FloorDto,
  type LightDto,
  type SceneMovement,
  type SceneVision,
  type TokenDisplay,
  type TokenLight,
  type TokenVision,
  type WallDto,
} from './geometry.js';
import {
  SCENE_KINDS,
  SCENE_MOODS,
  SpotlightSchema,
  TABLE_BACKGROUNDS,
  TOKEN_KINDS,
  type SceneKind,
  type SceneMood,
  type SeatDto,
  type SpotlightDto,
  type TableBackground,
  type TokenKind,
} from './theater.js';

const Id = z.number().int().positive();
const Coord = z.number().finite().min(-1_000_000).max(1_000_000);

// ---------- Cenas (RN-070) ----------

export const TOKEN_LAYERS = ['map', 'tokens', 'gm'] as const;
export type TokenLayer = (typeof TOKEN_LAYERS)[number];

export const FogOpSchema = z.object({
  t: z.enum(['reveal', 'hide']),
  x: Coord,
  y: Coord,
  w: z.number().positive().max(1_000_000),
  h: z.number().positive().max(1_000_000),
});
export type FogOp = z.infer<typeof FogOpSchema>;

export interface FogState {
  enabled: boolean;
  /** Operações em ordem; o cliente parte de "tudo coberto" e aplica uma a uma. */
  ops: FogOp[];
}

export const MAX_FOG_OPS = 500;

export interface SceneSummaryDto {
  id: number;
  name: string;
  sort: number;
  kind: SceneKind;
}

export interface SceneDto extends SceneSummaryDto {
  campaignId: number;
  /** Andares em ordem (RN-074); sempre há pelo menos um. Cada um tem o seu mapa. */
  floors: FloorDto[];
  width: number;
  height: number;
  gridSize: number;
  gridType: 'square' | 'none';
  gridColor: string;
  gridDistance: number;
  gridUnits: string;
  /**
   * Canto superior esquerdo da imagem do mapa (px da cena). A imagem ocupa
   * daí até (width, height); serve para alinhar a grade dela à da cena.
   */
  mapOffsetX: number;
  mapOffsetY: number;
  backgroundColor: string;
  /** Fundo de mesa pronto (modo teatro); o mapa do andar, se houver, tem precedência. */
  background: TableBackground | null;
  mood: SceneMood;
  /** Imagem em destaque para todos na cena ("Mostrar a todos"). */
  spotlight: SpotlightDto | null;
  fog: FogState;
  vision: SceneVision;
  movement: SceneMovement;
  version: number;
}

export const CreateSceneSchema = z.object({
  name: z.string().trim().min(1).max(120),
  kind: z.enum(SCENE_KINDS).default('map'),
  /** Mapa do primeiro andar. */
  mapAssetId: Id.nullable().default(null),
  width: z.number().int().min(100).max(20_000).optional(),
  height: z.number().int().min(100).max(20_000).optional(),
  gridSize: z.number().int().min(10).max(500).default(70),
});
export type CreateSceneInput = z.input<typeof CreateSceneSchema>;

export const ScenePatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    width: z.number().int().min(100).max(20_000),
    height: z.number().int().min(100).max(20_000),
    gridSize: z.number().int().min(10).max(500),
    gridType: z.enum(['square', 'none']),
    gridColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    gridDistance: z.number().positive().max(10_000),
    gridUnits: z.string().trim().max(16),
    mapOffsetX: z.number().finite().min(-500).max(500),
    mapOffsetY: z.number().finite().min(-500).max(500),
    backgroundColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    background: z.enum(TABLE_BACKGROUNDS).nullable(),
    mood: z.enum(SCENE_MOODS),
    spotlight: SpotlightSchema.nullable(),
    sort: z.number().int().min(0).max(100_000),
    vision: SceneVisionSchema,
    movement: z.enum(SCENE_MOVEMENT),
  })
  .partial();

export const UpdateSceneSchema = z.object({
  id: Id,
  version: z.number().int().positive(),
  patch: ScenePatchSchema,
});

// ---------- Tokens (RN-075/RN-076) ----------

export interface TokenDto {
  id: number;
  sceneId: number;
  floorId: number;
  kind: TokenKind;
  /** Vazio quando quem recebe não pode ver o nome (`displayName`). */
  name: string;
  imageAssetId: number | null;
  imageUrl: string | null;
  x: number;
  y: number;
  /** Tamanho em células da grade. */
  width: number;
  height: number;
  layer: TokenLayer;
  color: string;
  /** Usuários que podem mover o token (além dos mestres e dos donos do ator). */
  controlledBy: number[];
  /** Ator representado (M2). */
  actorId: number | null;
  /** Vinculado: usa a ficha do ator. Não vinculado: ficha própria (ator + delta). */
  actorLink: boolean;
  /** Recursos da ficha mostrados como barras (RN-072/RN-075). */
  bar1: string | null;
  bar2: string | null;
  /** Fonte de visão (RN-073), com visão no escuro em unidades da cena. */
  vision: TokenVision;
  /** Luz que o token carrega. */
  light: TokenLight;
  /** Quem vê nome e barras (RN-075). */
  displayName: TokenDisplay;
  displayBars: TokenDisplay;
  /** Quem vê as condições no token (RN-075). */
  displayEffects: TokenDisplay;
  /** Condições e efeitos visíveis para quem recebe. */
  effects: TokenEffectDto[];
  /** Algum jogador controla o token (fonte de visão do grupo). */
  party: boolean;
  /**
   * Ficha efetiva de um token não vinculado, já recortada para quem recebe.
   * Tokens vinculados usam a ficha do ator (`ActorDto.values`).
   */
  sheet: SheetView | null;
  version: number;
}

export const TokenFieldsSchema = z.object({
  kind: z.enum(TOKEN_KINDS),
  name: z.string().trim().min(1).max(100),
  imageAssetId: Id.nullable(),
  x: Coord,
  y: Coord,
  width: z.number().min(0.25).max(30),
  height: z.number().min(0.25).max(30),
  layer: z.enum(TOKEN_LAYERS),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  controlledBy: z.array(Id).max(50),
  actorId: Id.nullable(),
  actorLink: z.boolean(),
  bar1: FieldKeySchema.nullable(),
  bar2: FieldKeySchema.nullable(),
  floorId: Id,
  vision: TokenVisionSchema,
  light: TokenLightSchema,
  displayName: z.enum(TOKEN_DISPLAYS),
  displayBars: z.enum(TOKEN_DISPLAYS),
  displayEffects: z.enum(TOKEN_DISPLAYS),
});

export const CreateTokenSchema = TokenFieldsSchema.partial({
  kind: true,
  imageAssetId: true,
  width: true,
  height: true,
  layer: true,
  color: true,
  controlledBy: true,
  name: true,
  actorId: true,
  actorLink: true,
  bar1: true,
  bar2: true,
  floorId: true,
  vision: true,
  light: true,
  displayName: true,
  displayBars: true,
  displayEffects: true,
}).extend({ sceneId: Id });
export type CreateTokenInput = z.input<typeof CreateTokenSchema>;

export const UpdateTokenSchema = z.object({
  id: Id,
  version: z.number().int().positive(),
  patch: TokenFieldsSchema.partial(),
});
export type UpdateTokenInput = z.infer<typeof UpdateTokenSchema>;

/** Campos que um jogador (não mestre) pode alterar num token que controla. */
export const PLAYER_TOKEN_FIELDS = ['x', 'y'] as const;

// ---------- Chat e rolagens (RN-050..056) ----------

/**
 * - public: todos veem.
 * - gm: autor e mestres veem (rolagem privada).
 * - blind: só mestres veem o resultado; o autor sabe que rolou, sem o resultado.
 * - whisper: autor e destinatários escolhidos.
 */
export const MESSAGE_VISIBILITIES = ['public', 'gm', 'blind', 'whisper'] as const;
export type MessageVisibility = (typeof MESSAGE_VISIBILITIES)[number];

export const SendChatSchema = z.object({
  text: z.string().trim().min(1).max(2000),
  visibility: z.enum(['public', 'whisper']).default('public'),
  recipients: z.array(Id).max(50).default([]),
});
export type SendChatInput = z.input<typeof SendChatSchema>;

export const RollSchema = z.object({
  expression: z.string().trim().min(1).max(500),
  label: z.string().trim().max(200).optional(),
  visibility: z.enum(MESSAGE_VISIBILITIES).default('public'),
  recipients: z.array(Id).max(50).default([]),
  /** Ficha de onde vêm os `@campo` da expressão (`1d20 + @for_mod`). */
  actorId: Id.optional(),
  tokenId: Id.optional(),
});
export type RollInput = z.input<typeof RollSchema>;

export interface ChatMessageDto {
  id: number;
  campaignId: number;
  authorId: number;
  authorName: string;
  kind: 'text' | 'roll';
  text: string | null;
  /** Ausente quando o espectador não pode ver o resultado (rolagem às cegas). */
  roll: RollResult | null;
  visibility: MessageVisibility;
  recipients: number[];
  /** true quando o conteúdo foi ocultado para este espectador. */
  redacted: boolean;
  createdAt: string;
}

export const ChatHistorySchema = z.object({
  beforeId: Id.optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

// ---------- Efêmeros: ping e régua ----------

export const PingSchema = z.object({ sceneId: Id, x: Coord, y: Coord });
export type PingInput = z.infer<typeof PingSchema>;

export const RulerSchema = z.object({
  sceneId: Id,
  /** null apaga a régua. */
  points: z
    .array(z.object({ x: Coord, y: Coord }))
    .min(2)
    .max(32)
    .nullable(),
});
export type RulerInput = z.infer<typeof RulerSchema>;

// ---------- Entrada na campanha ----------

export const JoinCampaignSchema = z.object({ campaignId: Id });

export interface PresenceMemberDto {
  userId: number;
  displayName: string;
  role: CampaignRole;
  online: boolean;
  /** Personagem com que o jogador está sentado à mesa (modo teatro). */
  seat: SeatDto | null;
}

export interface JoinResultDto {
  campaign: { id: number; name: string; status: string; activeSceneId: number | null };
  me: { userId: number; role: CampaignRole };
  members: PresenceMemberDto[];
  /** Mestres recebem todas as cenas; jogadores só a ativa. */
  scenes: SceneSummaryDto[];
  chat: ChatMessageDto[];
  system: SystemStateDto;
  /** Atores que o espectador pode ver (posse limitada ou mais). */
  actors: ActorDto[];
}

export interface SceneStateDto {
  scene: SceneDto;
  tokens: TokenDto[];
  walls: WallDto[];
  lights: LightDto[];
  /** Combate da cena, se houver (RN-060). */
  combat: CombatDto | null;
}

// ---------- Acks ----------

export type AckOk<T> = { ok: true; data: T };
export type AckError = { ok: false; error: string; message: string; current?: unknown };
export type Ack<T> = AckOk<T> | AckError;

/** Eventos servidor → cliente. */
export interface ServerToClientEvents {
  'member:presence': (p: { userId: number; online: boolean }) => void;
  'member:updated': (p: { members: PresenceMemberDto[] }) => void;
  /** Você foi removido da campanha (ou saiu por outra aba). */
  'member:removed': (p: { campaignId: number }) => void;
  'campaign:updated': (p: { name: string; status: string; activeSceneId: number | null }) => void;
  'scene:activated': (p: { sceneId: number | null }) => void;
  'scene:list': (p: { scenes: SceneSummaryDto[] }) => void;
  'scene:updated': (p: { scene: SceneDto }) => void;
  'scene:deleted': (p: { sceneId: number }) => void;
  'fog:updated': (p: { sceneId: number; fog: FogState; version: number }) => void;
  'token:created': (p: { token: TokenDto }) => void;
  'token:updated': (p: { token: TokenDto }) => void;
  'token:deleted': (p: { sceneId: number; tokenId: number }) => void;
  /**
   * Lista completa dos tokens que você vê na cena (visão ou névoa ligada).
   * Descarte os que não estão nela e busque os que faltam com `token:fetch`.
   */
  'tokens:visible': (p: { sceneId: number; ids: number[] }) => void;
  'wall:upserted': (p: { sceneId: number; walls: WallDto[] }) => void;
  'wall:deleted': (p: { sceneId: number; ids: number[] }) => void;
  'light:upserted': (p: { sceneId: number; lights: LightDto[] }) => void;
  'light:deleted': (p: { sceneId: number; ids: number[] }) => void;
  /** O mestre apagou a exploração da cena: esqueça as áreas já vistas. */
  'exploration:reset': (p: { sceneId: number }) => void;
  'chat:message': (p: { message: ChatMessageDto }) => void;
  'actor:upserted': (p: { actor: ActorDto }) => void;
  /** O ator foi apagado ou você deixou de poder vê-lo. */
  'actor:removed': (p: { actorId: number }) => void;
  'system:updated': (p: { system: SystemStateDto }) => void;
  /** Estado completo do combate da cena; null = encerrado. */
  'combat:updated': (p: { sceneId: number; combat: CombatDto | null }) => void;
  /** Documento criado ou alterado (só chega a quem pode vê-lo). */
  'document:changed': (p: { document: DocumentSummaryDto }) => void;
  /** Documento apagado ou que você deixou de poder ver. */
  'document:removed': (p: { id: number }) => void;
  /** Conteúdo de uma fonte mudou: recarregue a lista se ela estiver aberta. */
  'compendium:changed': (p: { source: string; deleted?: boolean }) => void;
  /** Módulos ativados, desativados, pausados ou reconfigurados: a mesa recarrega a lista. */
  'modules:changed': (p: { moduleId: string }) => void;
  /** Pacotes instalados mudaram (sistemas, módulos, conteúdo): recarregar listas. */
  'packages:changed': (p: Record<string, never>) => void;
  /** Um módulo gravou uma chave (para os painéis do módulo relerem). */
  'module:store': (p: { moduleId: string; key: string }) => void;
  /** Macros da campanha mudaram (criadas, editadas, apagadas, compartilhadas). */
  'macros:changed': (p: { id: number; deleted?: boolean }) => void;
  ping: (p: { sceneId: number; x: number; y: number; userId: number; color: string }) => void;
  ruler: (p: {
    sceneId: number;
    userId: number;
    points: { x: number; y: number }[] | null;
  }) => void;
}
