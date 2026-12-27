import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  datetime,
  double,
  int,
  index,
  mediumtext,
  mysqlEnum,
  uniqueIndex,
  mysqlTable,
  primaryKey,
  text,
  varchar,
  type AnyMySqlColumn,
} from 'drizzle-orm/mysql-core';
import { json } from './json.js';
import {
  CAMPAIGN_ROLES,
  DOOR_STATES,
  MESSAGE_VISIBILITIES,
  OWNERSHIP_LEVELS,
  SCENE_KINDS,
  SCENE_MOODS,
  SCENE_MOVEMENT,
  TABLE_BACKGROUNDS,
  TOKEN_DISPLAYS,
  TOKEN_KINDS,
  type SpotlightInput,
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
  EFFECT_UNITS,
  type ModifierDef,
  COMPENDIUM_SCOPES,
  DOC_KINDS,
  DOC_VISIBILITIES,
  ENTRY_KINDS,
  LINK_TARGETS,
  type EntryContent,
  type SessionInfo,
  type SourceRef,
  MACRO_KINDS,
  type ApiScope,
  type Capability,
  type MacroStep,
  type ModuleSettings,
  PACKAGE_KINDS,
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
    /** Personagem com que o jogador senta à mesa (modo teatro); null = o primeiro que possui. */
    seatActorId: fk('seat_actor_id').references((): AnyMySqlColumn => actors.id, {
      onDelete: 'set null',
    }),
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
    /** Null = asset da biblioteca pessoal do dono (só ele lê). */
    campaignId: fk('campaign_id').references(() => campaigns.id, { onDelete: 'cascade' }),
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
    kind: mysqlEnum('kind', SCENE_KINDS).notNull().default('map'),
    sort: int('sort', { unsigned: true }).notNull().default(0),
    width: int('width', { unsigned: true }).notNull().default(2100),
    height: int('height', { unsigned: true }).notNull().default(1400),
    gridSize: int('grid_size', { unsigned: true }).notNull().default(70),
    gridType: mysqlEnum('grid_type', ['square', 'none']).notNull().default('square'),
    gridColor: varchar('grid_color', { length: 7 }).notNull().default('#000000'),
    gridDistance: double('grid_distance').notNull().default(1.5),
    gridUnits: varchar('grid_units', { length: 16 }).notNull().default('m'),
    /** Canto superior esquerdo da imagem do mapa, para alinhar a grade dela à da cena. */
    mapOffsetX: double('map_offset_x').notNull().default(0),
    mapOffsetY: double('map_offset_y').notNull().default(0),
    backgroundColor: varchar('background_color', { length: 7 }).notNull().default('#1f1d24'),
    /** Fundo de mesa pronto (modo teatro). */
    background: mysqlEnum('background', TABLE_BACKGROUNDS),
    mood: mysqlEnum('mood', SCENE_MOODS).notNull().default('none'),
    /** "Mostrar a todos": imagem em destaque para quem está na cena. */
    spotlight: json('spotlight').$type<SpotlightInput>(),
    fog: json('fog')
      .$type<FogState>()
      .notNull()
      // Literal JSON, não JSON_OBJECT(..., false): no MariaDB `false` vira o número 0.
      .default(sql`('{"enabled": false, "ops": []}')`),
    /** Visão dinâmica e luz ambiente (RN-073). */
    vision: json('vision')
      .$type<SceneVision>()
      .notNull()
      // Literal JSON, não JSON_OBJECT(..., false): no MariaDB `false` vira o número 0.
      .default(sql`('{"enabled": false, "ambient": "bright", "exploration": false}')`),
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
    /** Origem no compêndio (RN-083). */
    source: json('source').$type<SourceRef>(),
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
    kind: mysqlEnum('kind', TOKEN_KINDS).notNull().default('token'),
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
      // Literal JSON, não JSON_OBJECT(..., false): no MariaDB `false` vira o número 0.
      .default(sql`('{"enabled": false, "range": null}')`),
    /** Luz que o token carrega. */
    light: json('light').$type<TokenLight>(),
    /** RN-075: quem vê nome e barras. */
    displayName: mysqlEnum('display_name', TOKEN_DISPLAYS).notNull().default('always'),
    displayBars: mysqlEnum('display_bars', TOKEN_DISPLAYS).notNull().default('always'),
    displayEffects: mysqlEnum('display_effects', TOKEN_DISPLAYS).notNull().default('always'),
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

/** Itens de um ator (RN-040..045). */
export const items = mysqlTable(
  'items',
  {
    id: id(),
    campaignId: fk('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    actorId: fk('actor_id')
      .notNull()
      .references(() => actors.id, { onDelete: 'cascade' }),
    type: varchar('type', { length: 32 }).notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    imageAssetId: fk('image_asset_id').references(() => assets.id, { onDelete: 'set null' }),
    /** Campos do item (caminho -> valor). */
    data: json('data')
      .$type<SheetValues>()
      .notNull()
      .default(sql`(JSON_OBJECT())`),
    quantity: int('quantity').notNull().default(1),
    /** Espaço em que está equipado; null = guardado. */
    slot: varchar('slot', { length: 32 }),
    sort: int('sort').notNull().default(0),
    /** Origem no compêndio (RN-083). */
    source: json('source').$type<SourceRef>(),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('items_actor_idx').on(t.actorId, t.sort)],
);

/** Combate de uma cena (RN-060..063): no máximo um por cena. */
export const combats = mysqlTable('combats', {
  id: id(),
  campaignId: fk('campaign_id')
    .notNull()
    .references(() => campaigns.id, { onDelete: 'cascade' }),
  sceneId: fk('scene_id')
    .notNull()
    .unique()
    .references(() => scenes.id, { onDelete: 'cascade' }),
  started: boolean('started').notNull().default(false),
  round: int('round').notNull().default(0),
  activeCombatantId: fk('active_combatant_id'),
  /** Posição mais avançada já alcançada: efeitos só contam ao passar dela. */
  highRound: int('high_round').notNull().default(0),
  highOrdinal: int('high_ordinal').notNull().default(-1),
  version: version(),
  createdAt: createdAt(),
});

export const combatants = mysqlTable(
  'combatants',
  {
    id: id(),
    combatId: fk('combat_id')
      .notNull()
      .references(() => combats.id, { onDelete: 'cascade' }),
    tokenId: fk('token_id')
      .notNull()
      .references(() => tokens.id, { onDelete: 'cascade' }),
    initiative: double('initiative'),
    tiebreak: double('tiebreak'),
    hidden: boolean('hidden').notNull().default(false),
    defeated: boolean('defeated').notNull().default(false),
    sort: int('sort').notNull().default(0),
  },
  (t) => [
    index('combatants_combat_idx').on(t.combatId),
    index('combatants_token_idx').on(t.tokenId),
  ],
);

/** Efeitos e condições (RN-064/RN-065) num ator ou num token não vinculado. */
export const effects = mysqlTable(
  'effects',
  {
    id: id(),
    campaignId: fk('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    actorId: fk('actor_id')
      .notNull()
      .references(() => actors.id, { onDelete: 'cascade' }),
    /** Token não vinculado que carrega o efeito; null = vale para o ator. */
    tokenId: fk('token_id').references(() => tokens.id, { onDelete: 'cascade' }),
    conditionId: varchar('condition_id', { length: 32 }),
    name: varchar('name', { length: 60 }).notNull(),
    icon: varchar('icon', { length: 16 }).notNull(),
    /** Modificadores de efeitos livres (condições usam os do sistema). */
    modifiers: json('modifiers')
      .$type<ModifierDef[]>()
      .notNull()
      .default(sql`(JSON_ARRAY())`),
    unit: mysqlEnum('unit', EFFECT_UNITS).notNull().default('unlimited'),
    remaining: int('remaining'),
    expiresAt: datetime('expires_at', { fsp: 3 }),
    /** Combate em que foi aplicado (some quando ele acaba). */
    combatId: fk('combat_id').references(() => combats.id, { onDelete: 'cascade' }),
    /** Combatente em cujo início de turno as rodadas contam. */
    anchorCombatantId: fk('anchor_combatant_id'),
    /** Rodada e combatente ativo quando foi aplicado (o turno atual não conta). */
    appliedRound: int('applied_round'),
    appliedTurnId: fk('applied_turn_id'),
    hidden: boolean('hidden').notNull().default(false),
    version: version(),
    createdAt: createdAt(),
  },
  (t) => [
    index('effects_actor_idx').on(t.actorId),
    index('effects_token_idx').on(t.tokenId),
    index('effects_expires_idx').on(t.expiresAt),
  ],
);

/** Compêndios da campanha e bibliotecas pessoais (RN-080..083). */
export const compendiums = mysqlTable(
  'compendiums',
  {
    id: id(),
    scope: mysqlEnum('scope', COMPENDIUM_SCOPES).notNull(),
    /** Preenchido no escopo `campaign`. */
    campaignId: fk('campaign_id').references(() => campaigns.id, { onDelete: 'cascade' }),
    ownerId: fk('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 100 }).notNull(),
    description: text('description'),
    /** Null = independente de sistema (RN-081). */
    systemId: varchar('system_id', { length: 64 }),
    playerVisible: boolean('player_visible').notNull().default(false),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('compendiums_campaign_idx').on(t.campaignId),
    index('compendiums_owner_idx').on(t.ownerId, t.scope),
  ],
);

export const compendiumEntries = mysqlTable(
  'compendium_entries',
  {
    id: id(),
    compendiumId: fk('compendium_id')
      .notNull()
      .references(() => compendiums.id, { onDelete: 'cascade' }),
    kind: mysqlEnum('kind', ENTRY_KINDS).notNull(),
    type: varchar('type', { length: 32 }),
    name: varchar('name', { length: 100 }).notNull(),
    folder: varchar('folder', { length: 60 }),
    imageAssetId: fk('image_asset_id').references(() => assets.id, { onDelete: 'set null' }),
    content: json('content').$type<EntryContent>().notNull(),
    contentHash: varchar('content_hash', { length: 64 }).notNull(),
    sort: int('sort').notNull().default(0),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('compendium_entries_idx').on(t.compendiumId, t.kind, t.name)],
);

/** Diário da campanha (RN-090..094). */
export const documents = mysqlTable(
  'documents',
  {
    id: id(),
    campaignId: fk('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    ownerId: fk('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: mysqlEnum('kind', DOC_KINDS).notNull().default('page'),
    folder: varchar('folder', { length: 60 }).notNull().default(''),
    title: varchar('title', { length: 150 }).notNull(),
    content: mediumtext('content').notNull(),
    visibility: mysqlEnum('visibility', DOC_VISIBILITIES).notNull().default('gm'),
    session: json('session').$type<SessionInfo>(),
    sort: int('sort').notNull().default(0),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('documents_campaign_idx').on(t.campaignId, t.folder, t.sort)],
);

/** Jogadores que veem um documento `users` (RN-091). */
export const documentShares = mysqlTable(
  'document_shares',
  {
    documentId: fk('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    userId: fk('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.documentId, t.userId] }),
    index('document_shares_user_idx').on(t.userId),
  ],
);

/** Associações (RN-092), recalculadas a partir dos links `vtt:` do conteúdo. */
export const documentLinks = mysqlTable(
  'document_links',
  {
    documentId: fk('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    targetType: mysqlEnum('target_type', LINK_TARGETS).notNull(),
    targetId: fk('target_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.documentId, t.targetType, t.targetId] }),
    index('document_links_target_idx').on(t.targetType, t.targetId),
  ],
);

/** Histórico de versões (RN-093). */
export const documentVersions = mysqlTable(
  'document_versions',
  {
    id: id(),
    documentId: fk('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    n: int('n').notNull(),
    title: varchar('title', { length: 150 }).notNull(),
    content: mediumtext('content').notNull(),
    session: json('session').$type<SessionInfo>(),
    userId: fk('user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('document_versions_n_idx').on(t.documentId, t.n)],
);

/** Módulos ativos por campanha (RN-114): capacidades aprovadas pelo mestre. */
export const campaignModules = mysqlTable(
  'campaign_modules',
  {
    campaignId: fk('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    moduleId: varchar('module_id', { length: 64 }).notNull(),
    enabled: boolean('enabled').notNull().default(false),
    granted: json('granted')
      .$type<Capability[]>()
      .notNull()
      .default(sql`(JSON_ARRAY())`),
    /** Versão do módulo cujas capacidades foram aprovadas. */
    approvedVersion: varchar('approved_version', { length: 32 }),
    settings: json('settings')
      .$type<ModuleSettings>()
      .notNull()
      .default(sql`(JSON_OBJECT())`),
    /** Mestre que ativou: é em nome dele que o módulo de servidor age. */
    enabledBy: fk('enabled_by').references(() => users.id, { onDelete: 'set null' }),
    /** Motivo da pausa automática (falhas seguidas). */
    pausedReason: varchar('paused_reason', { length: 300 }),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.campaignId, t.moduleId] })],
);

/** Dados guardados por um módulo numa campanha (chave -> JSON). */
export const moduleStore = mysqlTable(
  'module_store',
  {
    campaignId: fk('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    moduleId: varchar('module_id', { length: 64 }).notNull(),
    key: varchar('key', { length: 100 }).notNull(),
    value: json('value').notNull(),
    size: int('size', { unsigned: true }).notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.campaignId, t.moduleId, t.key] })],
);

/** Macros (RN-100..103). */
export const macros = mysqlTable(
  'macros',
  {
    id: id(),
    campaignId: fk('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    ownerId: fk('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 60 }).notNull(),
    icon: varchar('icon', { length: 16 }).notNull().default('⚡'),
    kind: mysqlEnum('kind', MACRO_KINDS).notNull(),
    steps: json('steps')
      .$type<MacroStep[]>()
      .notNull()
      .default(sql`(JSON_ARRAY())`),
    script: mediumtext('script').notNull(),
    shared: boolean('shared').notNull().default(false),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('macros_campaign_idx').on(t.campaignId, t.ownerId)],
);

/** Barra de atalhos de macros de cada pessoa numa campanha. */
export const macroSlots = mysqlTable(
  'macro_slots',
  {
    campaignId: fk('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    userId: fk('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    slot: int('slot').notNull(),
    macroId: fk('macro_id')
      .notNull()
      .references(() => macros.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.campaignId, t.userId, t.slot] })],
);

/** Tokens pessoais da API pública (só o hash é guardado). */
export const apiTokens = mysqlTable(
  'api_tokens',
  {
    id: id(),
    userId: fk('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 60 }).notNull(),
    prefix: varchar('prefix', { length: 16 }).notNull().unique(),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    scopes: json('scopes').$type<ApiScope[]>().notNull(),
    /** Só esta campanha; null = qualquer campanha em que a pessoa participa. */
    campaignId: fk('campaign_id').references(() => campaigns.id, { onDelete: 'cascade' }),
    expiresAt: datetime('expires_at', { fsp: 3 }),
    lastUsedAt: datetime('last_used_at', { fsp: 3 }),
    revokedAt: datetime('revoked_at', { fsp: 3 }),
    createdAt: createdAt(),
  },
  (t) => [index('api_tokens_user_idx').on(t.userId)],
);

/** Pacotes (sistemas, módulos, conteúdo) instalados pela administração (M8). */
export const installedPackages = mysqlTable(
  'installed_packages',
  {
    id: id(),
    kind: mysqlEnum('kind', PACKAGE_KINDS).notNull(),
    packageId: varchar('package_id', { length: 64 }).notNull(),
    version: varchar('version', { length: 32 }).notNull(),
    sha256: varchar('sha256', { length: 64 }).notNull(),
    size: int('size').notNull(),
    /** Chave do zip no armazenamento (`packages/<sha256>.zip`). */
    storageKey: varchar('storage_key', { length: 200 }).notNull(),
    /** `upload` ou a URL do catálogo de onde veio. */
    source: varchar('source', { length: 1000 }).notNull(),
    installedBy: fk('installed_by').references(() => users.id, { onDelete: 'set null' }),
    installedAt: createdAt('installed_at'),
  },
  (t) => [uniqueIndex('installed_packages_kind_id').on(t.kind, t.packageId)],
);
export type InstalledPackageRow = typeof installedPackages.$inferSelect;
