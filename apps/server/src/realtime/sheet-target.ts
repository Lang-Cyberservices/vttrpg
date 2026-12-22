/**
 * Alvo de uma edição de ficha ou ação: um ator, ou um token que o representa.
 * Token vinculado vale pelo ator; não vinculado escreve no próprio delta.
 */
import { and, eq, sql } from 'drizzle-orm';
import {
  applySheetChanges,
  canSeeField,
  canSeeScene,
  canSeeToken,
  projectSheet,
  sheetPaths,
  type ActorDto,
  type OwnershipLevel,
  type SheetValues,
  type SheetView,
  type SystemConfig,
  type TokenDto,
} from '@vttrpg/shared';
import { actors, tokens } from '../db/schema.js';
import { badRequest, forbidden, notFound } from '../http/errors.js';
import {
  actorLevel,
  loadSheetContext,
  logChanges,
  sheetFor,
  toActorDto,
  toTokenDto,
  type ActorRow,
  type SheetContext,
} from '../services/actors.js';
import type { TokenRow } from '../services/dto.js';
import { emitActorChange, emitTokenChange, emitUnlinkedTokens } from './emit.js';
import type { Kit, Session } from './kit.js';
import { loadScene } from './scene-handlers.js';

export interface SheetTarget {
  sc: SheetContext;
  actor: ActorRow;
  level: OwnershipLevel;
  cfg: SystemConfig;
  /** Token não vinculado (escreve no delta); null = escreve no ator. */
  token: TokenRow | null;
}

export async function loadSheetTarget(
  kit: Kit,
  s: Session,
  ref: { actorId?: number; tokenId?: number },
): Promise<SheetTarget> {
  const viewer = { userId: s.userId, role: s.role };
  let actorId = ref.actorId;
  let token: TokenRow | null = null;
  if (ref.tokenId) {
    const row = await kit.ctx.db.query.tokens.findFirst({ where: eq(tokens.id, ref.tokenId) });
    if (!row) throw notFound('Token não encontrado');
    const scene = await loadScene(kit, s.campaign.id, row.sceneId);
    if (!canSeeScene(scene.id, s.campaign.activeSceneId, viewer) || !canSeeToken(row, viewer)) {
      throw notFound('Token não encontrado');
    }
    if (!row.actorId) throw badRequest('Este token não representa um ator');
    actorId = row.actorId;
    if (!row.actorLink) token = row;
  }
  if (!actorId) throw badRequest('Informe actorId ou tokenId');
  const sc = await loadSheetContext(kit.ctx, s.campaign, [actorId]);
  const actor = sc.actors.get(actorId);
  const level = actorLevel(sc, actorId, viewer);
  if (!actor || (s.role !== 'gm' && level === 'none')) throw notFound('Ator não encontrado');
  return { sc, actor, level, cfg: sc.system.cfgFor(actor.type), token };
}

/** Valores guardados efetivos (ator + delta do token). */
export function storedValues(t: SheetTarget): SheetValues {
  return t.token ? { ...t.actor.data, ...t.token.delta } : t.actor.data;
}

/** Ficha calculada e recortada para quem está agindo. */
export function viewFor(t: SheetTarget, s: Session): SheetView {
  return projectSheet(t.cfg, sheetFor(t.sc, t.actor, t.token), t.level, s.role === 'gm');
}

/** Ninguém escreve num campo que não pode ver (ex.: anotações só do mestre). */
export function assertWritablePaths(t: SheetTarget, s: Session, paths: string[]): void {
  const info = sheetPaths(t.cfg);
  for (const path of paths) {
    const field = info.get(path)?.field;
    if (!field || !canSeeField(field.visibility, t.level, s.role === 'gm')) {
      throw forbidden(`Você não pode alterar '${path}'`);
    }
  }
}

/**
 * Grava alterações já validadas, mescladas campo a campo numa transação, com
 * histórico e entrega por espectador.
 */
export async function writeSheet(
  kit: Kit,
  s: Session,
  t: SheetTarget,
  /** null apaga o valor do delta (volta ao do ator). */
  changes: Record<string, SheetValues[string] | null>,
): Promise<{ actor?: ActorDto; token?: TokenDto }> {
  const { ctx } = kit;
  const viewer = { userId: s.userId, role: s.role };
  if (t.token) {
    const tokenId = t.token.id;
    const result = await ctx.db.transaction(async (tx) => {
      const [row] = await tx.select().from(tokens).where(eq(tokens.id, tokenId)).for('update');
      if (!row) throw notFound('Token não encontrado');
      const { values, changed } = applySheetChanges(row.delta, changes);
      await tx
        .update(tokens)
        .set({ delta: values, version: sql`${tokens.version} + 1` })
        .where(eq(tokens.id, tokenId));
      await logChanges(tx, {
        campaignId: s.campaign.id,
        entity: 'token',
        entityId: tokenId,
        userId: s.userId,
        changes: changed,
      });
      return { before: row, after: { ...row, delta: values, version: row.version + 1 } };
    });
    await emitTokenChange(kit, s.campaign, result.after.sceneId, result.before, result.after, t.sc);
    kit.events.emit(
      s.campaign.id,
      'actor.updated',
      { actorId: t.actor.id, tokenId, paths: Object.keys(changes) },
      { kind: 'gm' },
    );
    return { token: toTokenDto(result.after, t.sc, viewer) };
  }

  const actorId = t.actor.id;
  await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(actors)
      .where(and(eq(actors.id, actorId), eq(actors.campaignId, s.campaign.id)))
      .for('update');
    if (!row) throw notFound('Ator não encontrado');
    const { values, changed } = applySheetChanges(row.data, changes);
    await tx
      .update(actors)
      .set({ data: values, version: sql`${actors.version} + 1` })
      .where(eq(actors.id, actorId));
    await logChanges(tx, {
      campaignId: s.campaign.id,
      entity: 'actor',
      entityId: actorId,
      userId: s.userId,
      changes: changed,
    });
  });
  const after = await loadSheetContext(ctx, s.campaign, [actorId]);
  await emitActorChange(kit, s.campaign.id, actorId, t.sc, after);
  await emitUnlinkedTokens(kit, s.campaign, actorId, after);
  kit.events.emit(
    s.campaign.id,
    'actor.updated',
    { actorId, tokenId: null, paths: Object.keys(changes) },
    { kind: 'gm' },
  );
  return { actor: toActorDto(after, after.actors.get(actorId)!, viewer)! };
}
