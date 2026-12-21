/**
 * Atores, posse e projeção de fichas por espectador (RN-005/RN-006).
 * Nada aqui fala com sockets: só banco e regras.
 */
import { and, eq, inArray } from 'drizzle-orm';
import {
  canSeeField,
  computeSheet,
  effectiveOwnership,
  hasOwnership,
  projectSheet,
  sheetPaths,
  tokenDisplayVisible,
  type ActorDto,
  type ChangeDto,
  type ChangeLogEntryDto,
  type OwnershipLevel,
  type SheetView,
  type SystemConfig,
  type TokenDto,
  type Viewer,
} from '@vttrpg/shared';
import type { Database } from '../db/client.js';
import type { AppContext } from '../context.js';
import { actorOwnership, actors, changeLog } from '../db/schema.js';
import { assetUrl } from '../http/asset-routes.js';
import type { TokenRow } from './dto.js';
import type { CampaignRow } from './membership.js';
import { loadCampaignSystem, type CampaignSystem } from './systems.js';

export type ActorRow = typeof actors.$inferSelect;
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

// ---------- Contexto de projeção ----------

/** Tudo o que é preciso para projetar atores e tokens de uma campanha. */
export interface SheetContext {
  system: CampaignSystem;
  actors: Map<number, ActorRow>;
  /** actorId -> (userId -> nível concedido) */
  grants: Map<number, Map<number, OwnershipLevel>>;
}

export async function loadSheetContext(
  app: AppContext,
  campaign: CampaignRow,
  actorIds?: (number | null | undefined)[],
  db: Database | Tx = app.db,
): Promise<SheetContext> {
  const campaignId = campaign.id;
  const ids = actorIds ? [...new Set(actorIds.filter((x): x is number => !!x))] : undefined;
  const system = await loadCampaignSystem(app, campaign, db);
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
  return { system, actors: new Map(rows.map((r) => [r.id, r])), grants };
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
  const cfg = sc.system.cfgFor(actor.type);
  const sheet = projectSheet(cfg, computeSheet(cfg, actor.data), level, isGm);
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
  const cfg = sc.system.cfgFor(actor.type);
  const view = computeSheet(cfg, { ...actor.data, ...row.delta });
  return projectSheet(cfg, view, level, viewer.role === 'gm');
}

/** Algum jogador controla o token: está em `controlledBy` ou o ator tem dono. */
export function isPartyToken(row: TokenRow, sc: SheetContext): boolean {
  if (row.layer === 'gm') return false;
  if (row.controlledBy.length > 0) return true;
  const actor = row.actorId ? sc.actors.get(row.actorId) : undefined;
  if (!actor) return false;
  if (actor.defaultOwnership === 'owner') return true;
  for (const level of sc.grants.get(actor.id)?.values() ?? []) if (level === 'owner') return true;
  return false;
}

export function toTokenDto(row: TokenRow, sc: SheetContext, viewer: Viewer): TokenDto {
  const level = actorLevel(sc, row.actorId, viewer);
  const showName = tokenDisplayVisible(row.displayName, row, viewer, level);
  const showBars = tokenDisplayVisible(row.displayBars, row, viewer, level);
  return {
    id: row.id,
    sceneId: row.sceneId,
    floorId: row.floorId,
    name: showName ? row.name : '',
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
    bar1: showBars ? row.bar1 : null,
    bar2: showBars ? row.bar2 : null,
    vision: row.vision,
    light: row.light ?? null,
    displayName: row.displayName,
    displayBars: row.displayBars,
    party: isPartyToken(row, sc),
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
