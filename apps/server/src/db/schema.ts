import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  datetime,
  double,
  int,
  index,
  json,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';
import {
  CAMPAIGN_ROLES,
  DOOR_STATES,
  MESSAGE_VISIBILITIES,
  OWNERSHIP_LEVELS,
  SCENE_MOVEMENT,
  TOKEN_DISPLAYS,
  TOKEN_LAYERS,
  WALL_DOORS,
  type ChangeDto,
  type SceneVision,
  type TokenLight,
  type TokenVision,
  type FogState,
  type OwnershipLevel,
  type SheetValues,
  type CampaignSystemConfig,
} from '@vttrpg/shared';
import type { RollResult } from '@vttrpg/dice';

const id = () => bigint('id', { mode: 'number', unsigned: true }).primaryKey().autoincrement();
const fk = (name: string) => bigint(name, { mode: 'number', unsigned: true });
const createdAt = (name = 'created_at') =>
  datetime(name, { fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3)`);
const updatedAt = () =>
  datetime('updated_at', { fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3)`)
    .$onUpdate(() => new Date());

const version = () => bigint('version', { mode: 'number', unsigned: true }).notNull().default(1);

export const users = mysqlTable('users', {
  id: id(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  displayName: varchar('display_name', { length: 100 }).notNull(),
  passwordHash: varchar('password_hash', { length: 255 }).notNull(),
  isAdmin: boolean('is_admin').notNull().default(false),
  locale: varchar('locale', { length: 10 }).notNull().default('pt-BR'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const campaigns = mysqlTable(
  'campaigns',
  {
    id: id(),
    name: varchar('name', { length: 120 }).notNull(),
    description: text('description'),
    imageUrl: varchar('image_url', { length: 500 }),
    ownerId: fk('owner_id')
      .notNull()
      .references(() => users.id),
    /** Identificador do sistema de RPG (RN-011/RN-020), ex.: "simple", "srd5". */
    systemId: varchar('system_id', { length: 64 }).notNull().default('simple'),
    /** Versão do sistema que a campanha usa; outra major exige confirmação (RN-025). */
    systemVersion: varchar('system_version', { length: 32 }),
    /** RN-013: ativa, arquivada ou fechada para novos participantes. */
    status: mysqlEnum('status', ['active', 'archived', 'locked']).notNull().default('active'),
    /** RN-014: configurações próprias da campanha. */
    settings: json('settings')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`(JSON_OBJECT())`),
    /** Cena que os jogadores estão vendo (sem FK para evitar ciclo campaigns <-> scenes). */
    activeSceneId: fk('active_scene_id'),
    /** Versão para escrita otimista (RNF-005). */
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('campaigns_owner_idx').on(t.ownerId)],
);

export const campaignMembers = mysqlTable(
  'campaign_members',
  {
    campaignId: fk('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    userId: fk('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: mysqlEnum('role', CAMPAIGN_ROLES).notNull().default('player'),
    joinedAt: createdAt('joined_at'),
  },
  (t) => [
    primaryKey({ columns: [t.campaignId, t.userId] }),
    index('campaign_members_user_idx').on(t.userId),
  ],
);

/** Convites por link/código com validade e limite de usos (RN-012). */
export const campaignInvites = mysqlTable(
  'campaign_invites',
  {
    id: id(),
    campaignId: fk('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    code: varchar('code', { length: 32 }).notNull().unique(),
    role: mysqlEnum('role', ['player', 'observer']).notNull().default('player'),
    maxUses: int('max_uses', { unsigned: true }),
    uses: int('uses', { unsigned: true }).notNull().default(0),
    expiresAt: datetime('expires_at', { fsp: 3 }),
    revokedAt: datetime('revoked_at', { fsp: 3 }),
    createdBy: fk('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index('campaign_invites_campaign_idx').on(t.campaignId)],
);

/** Arquivos enviados (mapas, imagens de token). O binário fica no Storage. */
export const assets = mysqlTable(
  'assets',
  {
    id: id(),
    campaignId: fk('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    ownerId: fk('owner_id')
      .notNull()
      .references(() => users.id),
    storageKey: varchar('storage_key', { length: 255 }).notNull().unique(),
    name: varchar('name', { length: 255 }).notNull(),
    mime: varchar('mime', { length: 100 }).notNull(),
    size: int('size', { unsigned: true }).notNull(),
    width: int('width', { unsigned: true }),
    height: int('height', { unsigned: true }),
    createdAt: createdAt(),
  },
  (t) => [index('assets_campaign_idx').on(t.campaignId)],
);

/** Cenas (RN-070). */
export const scenes = mysqlTable(
  'scenes',
  {
    id: id(),
    campaignId: fk('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 120 }).notNull(),
    sort: int('sort', { unsigned: true }).notNull().default(0),
    width: int('width', { unsigned: true }).notNull().default(2100),
    height: int('height', { unsigned: true }).notNull().default(1400),
    gridSize: int('grid_size', { unsigned: true }).notNull().default(70),
    gridType: mysqlEnum('grid_type', ['square', 'none']).notNull().default('square'),
    gridColor: varchar('grid_color', { length: 7 }).notNull().default('#000000'),
    gridDistance: double('grid_distance').notNull().default(1.5),
    gridUnits: varchar('grid_units', { length: 16 }).notNull().default('m'),
    backgroundColor: varchar('background_color', { length: 7 }).notNull().default('#1f1d24'),
    fog: json('fog')
      .$type<FogState>()
      .notNull()
      .default(sql`(JSON_OBJECT('enabled', false, 'ops', JSON_ARRAY()))`),
    /** Visão dinâmica e luz ambiente (RN-073). */
    vision: json('vision')
      .$type<SceneVision>()
      .notNull()
      .default(sql`(JSON_OBJECT('enabled', false, 'ambient', 'bright', 'exploration', false))`),
    /** RN-076: o mestre trava o movimento dos jogadores. */
    movement: mysqlEnum('movement', SCENE_MOVEMENT).notNull().default('free'),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('scenes_campaign_idx').on(t.campaignId)],
);

/** Andares de uma cena (RN-074): cada um com o seu mapa, tokens, paredes e luzes. */
export const sceneFloors = mysqlTable(
  'scene_floors',
  {
    id: id(),
    sceneId: fk('scene_id')
      .notNull()
      .references(() => scenes.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 60 }).notNull(),
    sort: int('sort', { unsigned: true }).notNull().default(0),
    mapAssetId: fk('map_asset_id').references(() => assets.id, { onDelete: 'set null' }),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('scene_floors_scene_idx').on(t.sceneId, t.sort)],
);

/** Segmentos de parede e portas (RN-073). Coordenadas em pixels da cena. */
export const walls = mysqlTable(
  'walls',
  {
    id: id(),
    sceneId: fk('scene_id')
      .notNull()
      .references(() => scenes.id, { onDelete: 'cascade' }),
    floorId: fk('floor_id')
      .notNull()
      .references(() => sceneFloors.id, { onDelete: 'cascade' }),
    x1: double('x1').notNull(),
    y1: double('y1').notNull(),
    x2: double('x2').notNull(),
    y2: double('y2').notNull(),
    sight: boolean('sight').notNull().default(true),
    move: boolean('move').notNull().default(true),
    door: mysqlEnum('door', WALL_DOORS).notNull().default('none'),
    doorState: mysqlEnum('door_state', DOOR_STATES).notNull().default('closed'),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('walls_scene_idx').on(t.sceneId)],
);

/** Luzes da cena. Raios em unidades da cena. */
export const lights = mysqlTable(
  'lights',
  {
    id: id(),
    sceneId: fk('scene_id')
      .notNull()
      .references(() => scenes.id, { onDelete: 'cascade' }),
    floorId: fk('floor_id')
      .notNull()
      .references(() => sceneFloors.id, { onDelete: 'cascade' }),
    x: double('x').notNull(),
    y: double('y').notNull(),
    bright: double('bright').notNull().default(6),
    dim: double('dim').notNull().default(12),
    color: varchar('color', { length: 7 }).notNull().default('#ffd28a'),
    alpha: double('alpha').notNull().default(0.25),
    enabled: boolean('enabled').notNull().default(true),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('lights_scene_idx').on(t.sceneId)],
);

const LEVELS = Object.keys(OWNERSHIP_LEVELS) as [OwnershipLevel, ...OwnershipLevel[]];

/**
 * Personalização de um sistema numa campanha: configurações (RN-021) e, em
 * sistemas personalizáveis como o "Simples", os campos definidos pelo mestre.
 * Uma linha por sistema: trocar de sistema e voltar não perde nada.
 */
export const systemConfigs = mysqlTable(
  'system_configs',
  {
    campaignId: fk('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    systemId: varchar('system_id', { length: 64 }).notNull().default('simple'),
    config: json('config').$type<CampaignSystemConfig>().notNull(),
    version: version(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.campaignId, t.systemId] })],
);

/** Atores (RN-030..038): personagens, NPCs e criaturas, independentes de tokens. */
export const actors = mysqlTable(
  'actors',
  {
    id: id(),
    campaignId: fk('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 100 }).notNull(),
    type: varchar('type', { length: 32 }).notNull().default('pc'),
    imageAssetId: fk('image_asset_id').references(() => assets.id, { onDelete: 'set null' }),
    /** Posse de quem não tem entrada em actor_ownership. */
    defaultOwnership: mysqlEnum('default_ownership', LEVELS).notNull().default('none'),
    /** Valores editáveis da ficha, planos (caminho -> valor). Derivados não são guardados. */
    data: json('data')
      .$type<SheetValues>()
      .notNull()
      .default(sql`(JSON_OBJECT())`),
    createdBy: fk('created_by').references(() => users.id, { onDelete: 'set null' }),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('actors_campaign_idx').on(t.campaignId)],
);

export const actorOwnership = mysqlTable(
  'actor_ownership',
  {
    actorId: fk('actor_id')
      .notNull()
      .references(() => actors.id, { onDelete: 'cascade' }),
    userId: fk('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    level: mysqlEnum('level', LEVELS).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.actorId, t.userId] }),
    index('actor_ownership_user_idx').on(t.userId),
  ],
);

/** Histórico de alterações de fichas (RN-036). */
export const changeLog = mysqlTable(
  'change_log',
  {
    id: id(),
    campaignId: fk('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    entity: mysqlEnum('entity', ['actor', 'token']).notNull(),
    entityId: fk('entity_id').notNull(),
    userId: fk('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    changes: json('changes').$type<ChangeDto[]>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('change_log_entity_idx').on(t.entity, t.entityId, t.id)],
);

/** Tokens: representação visual numa cena (RN-075), opcionalmente de um ator. */
export const tokens = mysqlTable(
  'tokens',
  {
    id: id(),
    sceneId: fk('scene_id')
      .notNull()
      .references(() => scenes.id, { onDelete: 'cascade' }),
    floorId: fk('floor_id')
      .notNull()
      .references(() => sceneFloors.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 100 }).notNull(),
    imageAssetId: fk('image_asset_id').references(() => assets.id, { onDelete: 'set null' }),
    x: double('x').notNull().default(0),
    y: double('y').notNull().default(0),
    width: double('width').notNull().default(1),
    height: double('height').notNull().default(1),
    layer: mysqlEnum('layer', TOKEN_LAYERS).notNull().default('tokens'),
    color: varchar('color', { length: 7 }).notNull().default('#7c3aed'),
    controlledBy: json('controlled_by')
      .$type<number[]>()
      .notNull()
      .default(sql`(JSON_ARRAY())`),
    actorId: fk('actor_id').references(() => actors.id, { onDelete: 'set null' }),
    actorLink: boolean('actor_link').notNull().default(false),
    /** Token não vinculado: valores próprios sobre os do ator (caminho -> valor). */
    delta: json('delta')
      .$type<SheetValues>()
      .notNull()
      .default(sql`(JSON_OBJECT())`),
    bar1: varchar('bar1', { length: 32 }),
    bar2: varchar('bar2', { length: 32 }),
    /** Fonte de visão (RN-073). */
    vision: json('vision')
      .$type<TokenVision>()
      .notNull()
      .default(sql`(JSON_OBJECT('enabled', false, 'range', NULL))`),
    /** Luz que o token carrega. */
    light: json('light').$type<TokenLight>(),
    /** RN-075: quem vê nome e barras. */
    displayName: mysqlEnum('display_name', TOKEN_DISPLAYS).notNull().default('always'),
    displayBars: mysqlEnum('display_bars', TOKEN_DISPLAYS).notNull().default('always'),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('tokens_scene_idx').on(t.sceneId),
    index('tokens_actor_idx').on(t.actorId),
    index('tokens_floor_idx').on(t.floorId),
  ],
);

/** Chat e rolagens (RN-050..056). */
export const chatMessages = mysqlTable(
  'chat_messages',
  {
    id: id(),
    campaignId: fk('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    authorId: fk('author_id')
      .notNull()
      .references(() => users.id),
    kind: mysqlEnum('kind', ['text', 'roll']).notNull(),
    text: text('text'),
    roll: json('roll').$type<RollResult>(),
    visibility: mysqlEnum('visibility', MESSAGE_VISIBILITIES).notNull().default('public'),
    recipients: json('recipients')
      .$type<number[]>()
      .notNull()
      .default(sql`(JSON_ARRAY())`),
    createdAt: createdAt(),
  },
  (t) => [index('chat_messages_campaign_idx').on(t.campaignId, t.id)],
);
