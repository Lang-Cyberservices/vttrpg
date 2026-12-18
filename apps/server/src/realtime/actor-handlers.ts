import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import {
  ActorHistorySchema,
  CreateActorSchema,
  DuplicateActorSchema,
  OWNER_ACTOR_FIELDS,
  SheetError,
  SheetUpdateSchema,
  UpdateActorSchema,
  UpdateSystemSchema,
  applySheetChanges,
  canSeeField,
  canSeeScene,
  canSeeToken,
  defaultSheetValues,
  sheetPaths,
  validateSheetChanges,
  type ActorDto,
  type ChangeDto,
  type ChangeLogEntryDto,
  type SystemStateDto,
  type TokenDto,
} from '@vttrpg/shared';
import { z } from 'zod';
import {
  actorOwnership,
  actors,
  assets,
  campaignMembers,
  changeLog,
  systemConfigs,
  tokens,
  users,
} from '../db/schema.js';
import { badRequest, conflict, forbidden, notFound } from '../http/errors.js';
import {
  META_PATHS,
  actorLevel,
  loadSheetContext,
  loadSystem,
  logChanges,
  projectHistory,
  systemFor,
  toActorDto,
  toTokenDto,
} from '../services/actors.js';
import { campaignViewers, emitActorChange, emitTokenChange, emitUnlinkedTokens } from './emit.js';
import { handle, type Kit, type Session } from './kit.js';
import { loadScene } from './scene-handlers.js';
import type { IoSocket } from './types.js';

const Id = z.number().int().positive();

/** Lista de atores visíveis para o espectador (posse limitada ou mais). */
export async function listActors(kit: Kit, s: Session): Promise<ActorDto[]> {
  const sc = await loadSheetContext(kit.ctx.db, s.campaign.id);
  const viewer = { userId: s.userId, role: s.role };
  return [...sc.actors.values()]
    .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id)
    .map((a) => toActorDto(sc, a, viewer))
    .filter((a): a is ActorDto => a !== null);
}

export function registerActorHandlers(kit: Kit, socket: IoSocket): void {
  const { ctx, io } = kit;
  const viewerOf = (s: Session) => ({ userId: s.userId, role: s.role });

  async function assertAsset(s: Session, assetId: number | null | undefined) {
    if (!assetId) return;
    const asset = await ctx.db.query.assets.findFirst({
      where: and(eq(assets.id, assetId), eq(assets.campaignId, s.campaign.id)),
    });
    if (!asset) throw badRequest('Imagem não pertence a esta campanha');
  }

  /** Carrega o ator garantindo que é da campanha e visível; 404 caso contrário. */
  async function loadActor(s: Session, actorId: number) {
    const sc = await loadSheetContext(ctx.db, s.campaign.id, [actorId]);
    const actor = sc.actors.get(actorId);
    const level = actorLevel(sc, actorId, viewerOf(s));
    if (!actor || (s.role !== 'gm' && level === 'none')) throw notFound('Ator não encontrado');
    return { sc, actor, level };
  }

  const reloadCtx = (s: Session, actorId: number) =>
    loadSheetContext(ctx.db, s.campaign.id, [actorId]);

  handle(kit, socket, 'actor:list', z.object({}), { needsCampaign: true }, async (_i, s) =>
    listActors(kit, s),
  );

  // Jogadores criam os próprios personagens (critério do M2); quem cria é dono.
  handle(
    kit,
    socket,
    'actor:create',
    CreateActorSchema,
    { needsCampaign: true, write: true },
    async (input, s): Promise<ActorDto> => {
      if (s.role === 'observer') throw forbidden('Observadores não criam atores');
      await assertAsset(s, input.imageAssetId);
      const { config } = await loadSystem(ctx.db, s.campaign.id);
      const id = await ctx.db.transaction(async (tx) => {
        const [res] = await tx.insert(actors).values({
          campaignId: s.campaign.id,
          name: input.name,
          type: input.type,
          imageAssetId: input.imageAssetId,
          // PJs aparecem para o grupo (nome e campos "limitados"); NPCs ficam ocultos.
          defaultOwnership: input.type === 'pc' ? 'limited' : 'none',
          data: defaultSheetValues(config),
          createdBy: s.userId,
        });
        if (s.role !== 'gm') {
          await tx
            .insert(actorOwnership)
            .values({ actorId: res.insertId, userId: s.userId, level: 'owner' });
        }
        return res.insertId;
      });
      const sc = await reloadCtx(s, id);
      await emitActorChange(kit, s.campaign.id, id, null, sc);
      return toActorDto(sc, sc.actors.get(id)!, viewerOf(s))!;
    },
  );

  handle(
    kit,
    socket,
    'actor:update',
    UpdateActorSchema,
    { needsCampaign: true, write: true },
    async (input, s): Promise<ActorDto> => {
      const fields = Object.keys(input.patch);
      if (fields.length === 0) throw badRequest('Nada para alterar');
      const { sc: before, actor, level } = await loadActor(s, input.id);
      const allowed =
        s.role === 'gm' ||
        (level === 'owner' &&
          fields.every((f) => (OWNER_ACTOR_FIELDS as readonly string[]).includes(f)));
      if (!allowed) throw forbidden('Você não pode alterar este ator');
      await assertAsset(s, input.patch.imageAssetId);

      const { ownership, ...columns } = input.patch;
      if (ownership) {
        const memberIds = new Set(await campaignMemberIds(s.campaign.id));
        if (!Object.keys(ownership).every((u) => memberIds.has(Number(u)))) {
          throw badRequest('Posse para usuário fora da campanha');
        }
      }

      const ok = await ctx.db.transaction(async (tx) => {
        const [res] = await tx
          .update(actors)
          .set({ ...columns, version: sql`${actors.version} + 1` })
          .where(and(eq(actors.id, actor.id), eq(actors.version, input.version)));
        if (res.affectedRows === 0) return false;
        if (ownership) {
          await tx.delete(actorOwnership).where(eq(actorOwnership.actorId, actor.id));
          const rows = Object.entries(ownership).map(([userId, lvl]) => ({
            actorId: actor.id,
            userId: Number(userId),
            level: lvl,
          }));
          if (rows.length) await tx.insert(actorOwnership).values(rows);
        }
        const changes: ChangeDto[] = [];
        if (columns.name !== undefined && columns.name !== actor.name) {
          changes.push({ path: META_PATHS.name, from: actor.name, to: columns.name });
        }
        if (columns.type !== undefined && columns.type !== actor.type) {
          changes.push({ path: META_PATHS.type, from: actor.type, to: columns.type });
        }
        await logChanges(tx, {
          campaignId: s.campaign.id,
          entity: 'actor',
          entityId: actor.id,
          userId: s.userId,
          changes,
        });
        return true;
      });

      const after = await reloadCtx(s, actor.id);
      const dto = toActorDto(after, after.actors.get(actor.id)!, viewerOf(s));
      if (!ok) throw conflict('O ator foi alterado por outra pessoa', { current: dto });
      await emitActorChange(kit, s.campaign.id, actor.id, before, after);
      // Posse muda o que cada um vê da ficha dos tokens não vinculados.
      if (ownership || input.patch.defaultOwnership) {
        await emitUnlinkedTokens(kit, s.campaign, actor.id, after);
      }
      return dto!;
    },
  );

  async function campaignMemberIds(campaignId: number): Promise<number[]> {
    const rows = await ctx.db
      .select({ userId: campaignMembers.userId })
      .from(campaignMembers)
      .where(eq(campaignMembers.campaignId, campaignId));
    return rows.map((m) => m.userId);
  }

  handle(
    kit,
    socket,
    'actor:delete',
    z.object({ actorId: Id }),
    { needsCampaign: true, write: true },
    async ({ actorId }, s) => {
      const { sc, level } = await loadActor(s, actorId);
      if (level !== 'owner') throw forbidden('Só o mestre ou o dono apaga o ator');
      const linked = await ctx.db.select().from(tokens).where(eq(tokens.actorId, actorId));
      await ctx.db.transaction(async (tx) => {
        await tx.delete(actors).where(eq(actors.id, actorId));
        await tx
          .delete(changeLog)
          .where(and(eq(changeLog.entity, 'actor'), eq(changeLog.entityId, actorId)));
      });
      await emitActorChange(kit, s.campaign.id, actorId, sc, null);
      // RN-037: os tokens continuam na cena, só perdem o vínculo (FK set null).
      if (linked.length) {
        const viewers = await campaignViewers(kit, s.campaign.id);
        const empty = await loadSheetContext(ctx.db, s.campaign.id, []);
        const after = await ctx.db
          .select()
          .from(tokens)
          .where(
            inArray(
              tokens.id,
              linked.map((t) => t.id),
            ),
          );
        for (const row of after) {
          const prev = linked.find((t) => t.id === row.id)!;
          await emitTokenChange(kit, s.campaign, row.sceneId, prev, row, empty, viewers);
        }
      }
      return { actorId };
    },
  );

  handle(
    kit,
    socket,
    'actor:duplicate',
    DuplicateActorSchema,
    { needsCampaign: true, write: true, gmOnly: true },
    async (input, s): Promise<ActorDto> => {
      const { sc, actor } = await loadActor(s, input.id);
      const { config } = await loadSystem(ctx.db, s.campaign.id);
      const id = await ctx.db.transaction(async (tx) => {
        const [res] = await tx.insert(actors).values({
          campaignId: s.campaign.id,
          name: input.name ?? `${actor.name} (cópia)`.slice(0, 100),
          type: actor.type,
          imageAssetId: input.include.image ? actor.imageAssetId : null,
          defaultOwnership: input.include.ownership ? actor.defaultOwnership : 'none',
          data: input.include.values ? actor.data : defaultSheetValues(config),
          createdBy: s.userId,
        });
        const grants = sc.grants.get(actor.id);
        if (input.include.ownership && grants?.size) {
          await tx
            .insert(actorOwnership)
            .values(
              [...grants].map(([userId, level]) => ({ actorId: res.insertId, userId, level })),
            );
        }
        return res.insertId;
      });
      const after = await reloadCtx(s, id);
      await emitActorChange(kit, s.campaign.id, id, null, after);
      return toActorDto(after, after.actors.get(id)!, viewerOf(s))!;
    },
  );

  /**
   * Edição de valores da ficha, mesclada campo a campo numa transação (sem
   * versão do cliente): edições simultâneas em campos diferentes não se perdem.
   */
  handle(
    kit,
    socket,
    'sheet:update',
    SheetUpdateSchema,
    { needsCampaign: true, write: true },
    async (input, s): Promise<{ actor?: ActorDto; token?: TokenDto }> => {
      const viewer = viewerOf(s);
      const { config } = await loadSystem(ctx.db, s.campaign.id);

      let actorId = input.actorId;
      let tokenId: number | undefined;
      if (input.tokenId) {
        const row = await ctx.db.query.tokens.findFirst({ where: eq(tokens.id, input.tokenId) });
        if (!row) throw notFound('Token não encontrado');
        const scene = await loadScene(kit, s.campaign.id, row.sceneId);
        if (!canSeeScene(scene.id, s.campaign.activeSceneId, viewer) || !canSeeToken(row, viewer)) {
          throw notFound('Token não encontrado');
        }
        if (!row.actorId) throw badRequest('Este token não representa um ator');
        actorId = row.actorId;
        // Token vinculado edita o próprio ator.
        if (!row.actorLink) tokenId = row.id;
      }

      const { level, sc: before } = await loadActor(s, actorId!);
      if (level !== 'owner') throw forbidden('Só donos editam a ficha');

      let changes: ReturnType<typeof validateSheetChanges>;
      try {
        changes = validateSheetChanges(config, input.changes, { allowNull: !!tokenId });
      } catch (err) {
        if (err instanceof SheetError) throw badRequest(err.message, { path: err.path });
        throw err;
      }
      // Ninguém escreve num campo que não pode ver (ex.: anotações só do mestre).
      const paths = sheetPaths(config);
      for (const path of Object.keys(changes)) {
        const field = paths.get(path)!.field;
        if (!canSeeField(field.visibility, level, s.role === 'gm')) {
          throw forbidden(`Você não pode alterar '${path}'`);
        }
      }

      if (tokenId) {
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
        await emitTokenChange(
          kit,
          s.campaign,
          result.after.sceneId,
          result.before,
          result.after,
          before,
        );
        return { token: toTokenDto(result.after, before, viewer) };
      }

      await ctx.db.transaction(async (tx) => {
        const [row] = await tx.select().from(actors).where(eq(actors.id, actorId!)).for('update');
        if (!row) throw notFound('Ator não encontrado');
        const { values, changed } = applySheetChanges(row.data, changes);
        await tx
          .update(actors)
          .set({ data: values, version: sql`${actors.version} + 1` })
          .where(eq(actors.id, actorId!));
        await logChanges(tx, {
          campaignId: s.campaign.id,
          entity: 'actor',
          entityId: actorId!,
          userId: s.userId,
          changes: changed,
        });
      });
      const after = await reloadCtx(s, actorId!);
      await emitActorChange(kit, s.campaign.id, actorId!, before, after);
      await emitUnlinkedTokens(kit, s.campaign, actorId!, after);
      return { actor: toActorDto(after, after.actors.get(actorId!)!, viewer)! };
    },
  );

  handle(
    kit,
    socket,
    'actor:history',
    ActorHistorySchema,
    { needsCampaign: true },
    async (input, s): Promise<ChangeLogEntryDto[]> => {
      const viewer = viewerOf(s);
      let entity: 'actor' | 'token' = 'actor';
      let entityId = input.actorId!;
      let actorId = input.actorId!;
      if (input.tokenId) {
        const row = await ctx.db.query.tokens.findFirst({ where: eq(tokens.id, input.tokenId) });
        if (!row?.actorId) throw notFound('Token não encontrado');
        const scene = await loadScene(kit, s.campaign.id, row.sceneId);
        if (!canSeeScene(scene.id, s.campaign.activeSceneId, viewer) || !canSeeToken(row, viewer)) {
          throw notFound('Token não encontrado');
        }
        entity = 'token';
        entityId = row.id;
        actorId = row.actorId;
      }
      const { sc, level } = await loadActor(s, actorId);
      const rows = await ctx.db
        .select({ e: changeLog, userName: users.displayName })
        .from(changeLog)
        .innerJoin(users, eq(users.id, changeLog.userId))
        .where(
          and(
            eq(changeLog.campaignId, s.campaign.id),
            eq(changeLog.entity, entity),
            eq(changeLog.entityId, entityId),
            input.beforeId ? lt(changeLog.id, input.beforeId) : undefined,
          ),
        )
        .orderBy(desc(changeLog.id))
        .limit(input.limit);
      const entries: ChangeLogEntryDto[] = rows.map(({ e, userName }) => ({
        id: e.id,
        entity: e.entity,
        entityId: e.entityId,
        userId: e.userId,
        userName,
        changes: e.changes,
        createdAt: e.createdAt.toISOString(),
      }));
      return projectHistory(sc.cfg, entries, level, s.role === 'gm');
    },
  );

  // ---------- Schema da ficha (sistema "Simples") ----------

  handle(kit, socket, 'system:get', z.object({}), { needsCampaign: true }, async (_i, s) =>
    systemFor(await loadSystem(ctx.db, s.campaign.id), viewerOf(s)),
  );

  handle(
    kit,
    socket,
    'system:update',
    UpdateSystemSchema,
    { needsCampaign: true, write: true, gmOnly: true },
    async (input, s): Promise<SystemStateDto> => {
      const campaignId = s.campaign.id;
      const next = await ctx.db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(systemConfigs)
          .where(eq(systemConfigs.campaignId, campaignId))
          .for('update');
        const current = row?.version ?? 1;
        if (current !== input.version) return null;
        if (row) {
          await tx
            .update(systemConfigs)
            .set({ config: input.config, version: current + 1 })
            .where(eq(systemConfigs.campaignId, campaignId));
        } else {
          await tx
            .insert(systemConfigs)
            .values({ campaignId, config: input.config, version: current + 1 });
        }
        return current + 1;
      });
      const system = await loadSystem(ctx.db, campaignId);
      if (next === null)
        throw conflict('A ficha foi alterada por outra pessoa', { current: system });
      // Cada um recebe o schema que pode ver e recarrega atores e tokens.
      for (const { viewer, socketIds } of await campaignViewers(kit, campaignId)) {
        io.to(socketIds).emit('system:updated', { system: systemFor(system, viewer) });
      }
      return system;
    },
  );
}
