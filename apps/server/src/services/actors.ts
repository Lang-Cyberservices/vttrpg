/**
 * Atores, posse e projeção de fichas por espectador (RN-005/RN-006).
 * Nada aqui fala com sockets: só banco e regras.
 */
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  canSeeField,
  computeSheet,
  defaultSheetValues,
  effectiveOwnership,
  hasOwnership,
  projectSheet,
  sheetPaths,
  tokenDisplayVisible,
  type ActorDto,
  type ChangeDto,
  type ChangeLogEntryDto,
  type EffectDto,
  type ItemDto,
  type ItemTypeView,
  type ModifierDef,
  type OwnershipLevel,
  type SheetModifier,
  type SheetValue,
  type SheetValues,
  type TokenEffectDto,
  type SheetView,
  type SystemConfig,
  type TokenDto,
  type Viewer,
} from '@vttrpg/shared';
import type { Database } from '../db/client.js';
import type { AppContext } from '../context.js';
import { actorOwnership, actors, changeLog, effects, items } from '../db/schema.js';
import { assetUrl } from '../http/asset-routes.js';
import type { TokenRow } from './dto.js';
import type { CampaignRow } from './membership.js';
import { loadCampaignSystem, type CampaignSystem } from './systems.js';

export type ActorRow = typeof actors.$inferSelect;
export type ItemRow = typeof items.$inferSelect;
export type EffectRow = typeof effects.$inferSelect;
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

// ---------- Contexto de projeção ----------

/** Tudo o que é preciso para projetar atores e tokens de uma campanha. */
export interface SheetContext {
  system: CampaignSystem;
  actors: Map<number, ActorRow>;
  /** actorId -> (userId -> nível concedido) */
  grants: Map<number, Map<number, OwnershipLevel>>;
  /** actorId -> itens, em ordem. */
  items: Map<number, ItemRow[]>;
  /** actorId -> efeitos do ator (sem token). */
  effects: Map<number, EffectRow[]>;
  /** tokenId -> efeitos próprios de um token não vinculado. */
  tokenEffects: Map<number, EffectRow[]>;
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
  const itemMap = new Map<number, ItemRow[]>();
  const effectMap = new Map<number, EffectRow[]>();
  const tokenEffects = new Map<number, EffectRow[]>();
  const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
    const list = m.get(k);
    if (list) list.push(v);
    else m.set(k, [v]);
  };
  if (rows.length) {
    const actorIds = rows.map((r) => r.id);
    const [itemRows, effectRows] = await Promise.all([
      db
        .select()
        .from(items)
        .where(inArray(items.actorId, actorIds))
        .orderBy(asc(items.sort), asc(items.id)),
      db.select().from(effects).where(inArray(effects.actorId, actorIds)).orderBy(asc(effects.id)),
    ]);
    for (const i of itemRows) push(itemMap, i.actorId, i);
    for (const e of effectRows) {
      if (e.tokenId) push(tokenEffects, e.tokenId, e);
      else push(effectMap, e.actorId, e);
    }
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
  return {
    system,
    actors: new Map(rows.map((r) => [r.id, r])),
    grants,
    items: itemMap,
    effects: effectMap,
    tokenEffects,
  };
}

// ---------- Ficha calculada (com itens e efeitos) ----------

/** Valores de um item com os padrões dos campos do tipo. */
export function itemValues(type: ItemTypeView | undefined, data: SheetValues): SheetValues {
  if (!type) return data;
  const out = defaultSheetValues({ fields: type.fields });
  for (const k of Object.keys(out)) {
    const v = data[k];
    if (v !== undefined && typeof v === typeof out[k]) out[k] = v;
  }
  return out;
}

function numericConstants(values: Record<string, SheetValue>, prefix: string) {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(values)) {
    if (typeof v === 'number') out[prefix + k] = v;
    else if (typeof v === 'boolean') out[prefix + k] = v ? 1 : 0;
  }
  return out;
}

/** O item está valendo? Passivos sempre; os outros, equipados num espaço. */
export function itemActive(type: ItemTypeView | undefined, item: ItemRow): boolean {
  if (!type || type.modifiers.length === 0) return false;
  return type.passive || item.slot !== null;
}

/** Modificadores de uma condição (do sistema) ou de um efeito livre. */
export function effectModifiers(sc: SheetContext, e: EffectRow): ModifierDef[] {
  if (e.conditionId) {
    const cond = sc.system.state.conditions.find((c) => c.id === e.conditionId);
    if (cond) return cond.modifiers;
  }
  return e.modifiers;
}

/** Efeitos que valem para um ator (token null/vinculado) ou para um token não vinculado. */
export function effectsFor(
  sc: SheetContext,
  actorId: number,
  token: Pick<TokenRow, 'id' | 'actorLink'> | null,
): EffectRow[] {
  if (token && !token.actorLink) return sc.tokenEffects.get(token.id) ?? [];
  return sc.effects.get(actorId) ?? [];
}

/** Todos os modificadores sobre a ficha: itens ativos do ator e efeitos. */
export function sheetModifiers(
  sc: SheetContext,
  actor: ActorRow,
  token: Pick<TokenRow, 'id' | 'actorLink'> | null,
): SheetModifier[] {
  const settings = numericConstants(sc.system.state.settings, '_cfg.');
  const out: SheetModifier[] = [];
  for (const item of sc.items.get(actor.id) ?? []) {
    const type = sc.system.state.itemTypes.find((t) => t.id === item.type);
    if (!itemActive(type, item)) continue;
    const constants = { ...settings, ...numericConstants(itemValues(type, item.data), '_item.') };
    for (const m of type!.modifiers) out.push({ ...m, source: item.name, constants });
  }
  for (const e of effectsFor(sc, actor.id, token)) {
    for (const m of effectModifiers(sc, e)) out.push({ ...m, source: e.name, constants: settings });
  }
  return out;
}

/**
 * A ficha de um ator (ou de um token não vinculado) com derivados, itens
 * equipados e efeitos. É a única porta para calcular uma ficha no servidor.
 */
export function sheetFor(
  sc: SheetContext,
  actor: ActorRow,
  token: Pick<TokenRow, 'id' | 'actorLink' | 'delta'> | null,
  stored?: SheetValues,
): SheetView {
  const cfg = sc.system.cfgFor(actor.type);
  const values =
    stored ?? (token && !token.actorLink ? { ...actor.data, ...token.delta } : actor.data);
  return computeSheet(cfg, values, sheetModifiers(sc, actor, token));
}

function toItemDto(sc: SheetContext, item: ItemRow, level: OwnershipLevel, isGm: boolean): ItemDto {
  const type = sc.system.state.itemTypes.find((t) => t.id === item.type);
  const data: SheetValues = {};
  const values = itemValues(type, item.data);
  for (const f of type?.fields ?? []) {
    if (!canSeeField(f.visibility, level, isGm)) continue;
    for (const [k, v] of Object.entries(values)) {
      if (k === f.key || k.startsWith(`${f.key}.`)) data[k] = v;
    }
  }
  return {
    id: item.id,
    actorId: item.actorId,
    type: item.type,
    name: item.name,
    imageAssetId: item.imageAssetId,
    imageUrl: item.imageAssetId ? assetUrl(item.imageAssetId) : null,
    data,
    quantity: item.quantity,
    slot: item.slot,
    sort: item.sort,
    version: item.version,
  };
}

export function toEffectDto(sc: SheetContext, e: EffectRow): EffectDto {
  return {
    id: e.id,
    actorId: e.actorId,
    tokenId: e.tokenId,
    conditionId: e.conditionId,
    name: e.name,
    icon: e.icon,
    modifiers: effectModifiers(sc, e),
    unit: e.unit,
    remaining: e.remaining,
    expiresAt: e.expiresAt ? e.expiresAt.toISOString() : null,
    combatId: e.combatId,
    hidden: e.hidden,
    version: e.version,
  };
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
  const sheet = projectSheet(cfg, sheetFor(sc, actor, null), level, isGm);
  const grants = sc.grants.get(actor.id);
  const seesItems = isGm || hasOwnership(level, 'observer');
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
    base: sheet.base ?? {},
    modifiers: sheet.modifiers ?? {},
    items: seesItems
      ? (sc.items.get(actor.id) ?? []).map((i) => toItemDto(sc, i, level, isGm))
      : [],
    effects: (sc.effects.get(actor.id) ?? [])
      .filter((e) => isGm || !e.hidden)
      .map((e) => toEffectDto(sc, e)),
    source: isGm ? (actor.source ?? null) : null,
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
  return projectSheet(cfg, sheetFor(sc, actor, row), level, viewer.role === 'gm');
}

/** Condições no token para o espectador, conforme `displayEffects` (RN-075). */
function tokenEffects(
  sc: SheetContext,
  row: TokenRow,
  viewer: Viewer,
  level: OwnershipLevel,
): TokenEffectDto[] {
  if (!row.actorId) return [];
  if (!tokenDisplayVisible(row.displayEffects, row, viewer, level)) return [];
  return effectsFor(sc, row.actorId, row)
    .filter((e) => viewer.role === 'gm' || !e.hidden)
    .map((e) => ({ id: e.id, name: e.name, icon: e.icon, unit: e.unit, remaining: e.remaining }));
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
    kind: row.kind,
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
    displayEffects: row.displayEffects,
    effects: tokenEffects(sc, row, viewer, level),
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
export const META_PATHS = {
  name: '@name',
  image: '@image',
  type: '@type',
  /** Item criado/apagado; `@item:<nome>` = quantidade. */
  item: '@item',
  /** `@equip:<nome>` = espaço em que foi equipado. */
  equip: '@equip',
  effect: '@effect',
} as const;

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
