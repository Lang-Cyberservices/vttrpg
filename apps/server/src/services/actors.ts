/**
 * Atores, posse e projeção de fichas por espectador (RN-005/RN-006).
 * Nada aqui fala com sockets: só banco e regras.
 */
import { and, eq, inArray } from 'drizzle-orm';
import {
  DEFAULT_SYSTEM_CONFIG,
  SystemConfigSchema,
  canSeeField,
  computeSheet,
  effectiveOwnership,
  hasOwnership,
  projectSheet,
  sheetPaths,
  type ActorDto,
  type ChangeDto,
  type ChangeLogEntryDto,
  type OwnershipLevel,
  type SheetView,
  type SystemConfig,
  type SystemStateDto,
  type TokenDto,
  type Viewer,
} from '@vttrpg/shared';
import type { Database } from '../db/client.js';
import { actorOwnership, actors, changeLog, systemConfigs } from '../db/schema.js';
import { assetUrl } from '../http/asset-routes.js';
import type { TokenRow } from './dto.js';

export type ActorRow = typeof actors.$inferSelect;
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

// ---------- Sistema ----------

export async function loadSystem(db: Database | Tx, campaignId: number): Promise<SystemStateDto> {
  const row = await db.query.systemConfigs.findFirst({
    where: eq(systemConfigs.campaignId, campaignId),
  });
  if (!row) return { systemId: 'simple', config: DEFAULT_SYSTEM_CONFIG, version: 1 };
  // Reaplica defaults do schema (campos novos com default) sem confiar cegamente no banco.
  const parsed = SystemConfigSchema.safeParse(row.config);
  return {
    systemId: 'simple',
    config: parsed.success ? parsed.data : DEFAULT_SYSTEM_CONFIG,
    version: row.version,
  };
}

/** O que cada um recebe do schema: jogadores não veem campos só do mestre. */
export function systemFor(system: SystemStateDto, viewer: Viewer): SystemStateDto {
  if (viewer.role === 'gm') return system;
  return {
    ...system,
    config: { fields: system.config.fields.filter((f) => f.visibility !== 'gm') },
  };
}

// ---------- Contexto de projeção ----------

/** Tudo o que é preciso para projetar atores e tokens de uma campanha. */
export interface SheetContext {
  cfg: SystemConfig;
  actors: Map<number, ActorRow>;
  /** actorId -> (userId -> nível concedido) */
  grants: Map<number, Map<number, OwnershipLevel>>;
}

export async function loadSheetContext(
  db: Database | Tx,
  campaignId: number,
  actorIds?: (number | null | undefined)[],
): Promise<SheetContext> {
  const ids = actorIds ? [...new Set(actorIds.filter((x): x is number => !!x))] : undefined;
  const { config: cfg } = await loadSystem(db, campaignId);
  const rows =
    ids && ids.length === 0
      ? []
      : await db
          .select()
          .from(actors)
          .where(and(eq(actors.campaignId, campaignId), ids ? inArray(actors.id, ids) : undefined));
  const grants = new Map<number, Map<number, OwnershipLevel>>();
  if (rows.length) {
    const own = await db
      .select()
      .from(actorOwnership)
      .where(
        inArray(
          actorOwnership.actorId,
          rows.map((r) => r.id),
        ),
      );
    for (const o of own) {
      let m = grants.get(o.actorId);
      if (!m) grants.set(o.actorId, (m = new Map()));
      m.set(o.userId, o.level);
    }
  }
  return { cfg, actors: new Map(rows.map((r) => [r.id, r])), grants };
}

export function actorLevel(
  sc: SheetContext,
  actorId: number | null | undefined,
  viewer: Viewer,
): OwnershipLevel {
  const actor = actorId ? sc.actors.get(actorId) : undefined;
  if (!actor) return viewer.role === 'gm' ? 'owner' : 'none';
  const granted = sc.grants.get(actor.id)?.get(viewer.userId) ?? actor.defaultOwnership;
  return effectiveOwnership(viewer.role, granted);
}

/** DTO do ator para um espectador; null se ele não pode ver o ator. */
export function toActorDto(sc: SheetContext, actor: ActorRow, viewer: Viewer): ActorDto | null {
  const level = actorLevel(sc, actor.id, viewer);
  const isGm = viewer.role === 'gm';
  if (!isGm && level === 'none') return null;
  const sheet = projectSheet(sc.cfg, computeSheet(sc.cfg, actor.data), level, isGm);
  const grants = sc.grants.get(actor.id);
  return {
    id: actor.id,
    campaignId: actor.campaignId,
    name: actor.name,
    type: actor.type,
    imageAssetId: actor.imageAssetId,
    imageUrl: actor.imageAssetId ? assetUrl(actor.imageAssetId) : null,
    myLevel: level,
    defaultOwnership: isGm ? actor.defaultOwnership : null,
    ownership: isGm
      ? Object.fromEntries([...(grants ?? new Map())].map(([u, l]) => [String(u), l]))
      : null,
    values: sheet.values,
    errors: sheet.errors,
    createdBy: actor.createdBy,
    version: actor.version,
  };
}

/** Ficha efetiva de um token não vinculado, recortada para o espectador. */
function tokenSheet(sc: SheetContext, row: TokenRow, viewer: Viewer): SheetView | null {
  if (!row.actorId || row.actorLink) return null;
  const actor = sc.actors.get(row.actorId);
  if (!actor) return null;
  const level = actorLevel(sc, actor.id, viewer);
  const view = computeSheet(sc.cfg, { ...actor.data, ...row.delta });
  return projectSheet(sc.cfg, view, level, viewer.role === 'gm');
}

export function toTokenDto(row: TokenRow, sc: SheetContext, viewer: Viewer): TokenDto {
  return {
    id: row.id,
    sceneId: row.sceneId,
    name: row.name,
    imageAssetId: row.imageAssetId,
    imageUrl: row.imageAssetId ? assetUrl(row.imageAssetId) : null,
    x: row.x,
    y: row.y,
    width: row.width,
    height: row.height,
    layer: row.layer,
    color: row.color,
    controlledBy: row.controlledBy,
    actorId: row.actorId,
    actorLink: row.actorLink,
    bar1: row.bar1,
    bar2: row.bar2,
    sheet: tokenSheet(sc, row, viewer),
    version: row.version,
  };
}

// ---------- Histórico (RN-036) ----------

export async function logChanges(
  db: Database | Tx,
  entry: {
    campaignId: number;
    entity: 'actor' | 'token';
    entityId: number;
    userId: number;
    changes: ChangeDto[];
  },
): Promise<void> {
  if (entry.changes.length === 0) return;
  await db.insert(changeLog).values(entry);
}

/** Caminhos especiais do histórico para metadados do ator. */
export const META_PATHS = { name: '@name', image: '@image', type: '@type' } as const;

/**
 * Esconde do histórico o que o espectador não pode ver na ficha: alterações de
 * campos ocultos somem; se nada sobrar, a entrada inteira some.
 */
export function projectHistory(
  cfg: SystemConfig,
  entries: ChangeLogEntryDto[],
  level: OwnershipLevel,
  isGm: boolean,
): ChangeLogEntryDto[] {
  if (isGm) return entries;
  const paths = sheetPaths(cfg);
  const visible = (path: string) => {
    if (path.startsWith('@')) return hasOwnership(level, 'limited');
    const info = paths.get(path);
    return !!info && canSeeField(info.field.visibility, level, false);
  };
  return entries
    .map((e) => ({ ...e, changes: e.changes.filter((c) => visible(c.path)) }))
    .filter((e) => e.changes.length > 0);
}
