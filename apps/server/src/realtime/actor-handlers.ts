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
  UpdateSystemSettingsSchema,
  canSeeScene,
  canSeeToken,
  defaultSheetValues,
  validateSheetChanges,
  type ActorDto,
  type ChangeDto,
  type ChangeLogEntryDto,
  type SheetValue,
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
  items,
  systemConfigs,
  tokens,
  users,
} from '../db/schema.js';
import { badRequest, conflict, forbidden, notFound } from '../http/errors.js';
import {
  META_PATHS,
  actorLevel,
  loadSheetContext,
  logChanges,
  projectHistory,
  toActorDto,
} from '../services/actors.js';
import {
  assertSystemWritable,
  loadCampaignConfig,
  loadCampaignSystem,
  systemFor,
} from '../services/systems.js';
import { assertWritablePaths, loadSheetTarget, writeSheet } from './sheet-target.js';
import {
  campaignViewers,
  emitActorChange,
  emitSystemUpdated,
  emitSceneVisibility,
  emitTokenChange,
  emitUnlinkedTokens,
} from './emit.js';
import { handle, type Kit, type Session } from './kit.js';
import { loadScene } from './scene-handlers.js';
import type { IoSocket } from './types.js';

const Id = z.number().int().positive();

/** Lista de atores visíveis para o espectador (posse limitada ou mais). */
export async function listActors(kit: Kit, s: Session): Promise<ActorDto[]> {
  const sc = await loadSheetContext(kit.ctx, s.campaign);
  const viewer = { userId: s.userId, role: s.role };
  return [...sc.actors.values()]
    .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id)
    .map((a) => toActorDto(sc, a, viewer))
    .filter((a): a is ActorDto => a !== null);
}

export function registerActorHandlers(kit: Kit, socket: IoSocket): void {
  const { ctx } = kit;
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
    const sc = await loadSheetContext(ctx, s.campaign, [actorId]);
    const actor = sc.actors.get(actorId);
    const level = actorLevel(sc, actorId, viewerOf(s));
    if (!actor || (s.role !== 'gm' && level === 'none')) throw notFound('Ator não encontrado');
    return { sc, actor, level };
  }

  const reloadCtx = (s: Session, actorId: number) => loadSheetContext(ctx, s.campaign, [actorId]);

  handle(kit, socket, 'actor:list', z.object({}), { needsCampaign: true }, async (_i, s) =>
    listActors(kit, s),
  );

  // Um ator só, como quem pede o vê (API pública `actors.get`).
  handle(
    kit,
    socket,
    'actor:get',
    z.object({ actorId: Id }),
    { needsCampaign: true },
    async ({ actorId }, s): Promise<ActorDto> => {
      const { sc, actor } = await loadActor(s, actorId);
      const dto = toActorDto(sc, actor, viewerOf(s));
      if (!dto) throw notFound('Ator não encontrado');
      return dto;
    },
  );

  // Jogadores criam os próprios personagens (critério do M2) nos tipos que o
  // sistema permite; quem cria é dono.
  handle(
    kit,
    socket,
    'actor:create',
    CreateActorSchema,
    { needsCampaign: true, write: true },
    async (input, s): Promise<ActorDto> => {
      if (s.role === 'observer') throw forbidden('Observadores não criam atores');
      await assertAsset(s, input.imageAssetId);
      const system = await loadCampaignSystem(ctx, s.campaign);
      assertSystemWritable(system);
      const gm = s.role === 'gm';
      const allowedTypes = system.state.actorTypes.filter((t) => gm || t.playerCreatable);
      const type = input.type ? allowedTypes.find((t) => t.id === input.type) : allowedTypes[0];
      if (!type) {
        throw input.type && system.actorType(input.type)
          ? forbidden('Jogadores não criam atores deste tipo')
          : badRequest(`Tipo de ator desconhecido neste sistema`);
      }
      const id = await ctx.db.transaction(async (tx) => {
        const [res] = await tx.insert(actors).values({
          campaignId: s.campaign.id,
          name: input.name,
          type: type.id,
          imageAssetId: input.imageAssetId,
          // O sistema decide: PJs aparecem para o grupo; criaturas ficam ocultas.
          defaultOwnership: type.defaultOwnership,
          data: defaultSheetValues({ fields: type.fields }),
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
      kit.events.emit(
        s.campaign.id,
        'actor.created',
        { actorId: id, name: input.name, type: type.id },
        { kind: 'gm' },
      );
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
      if (input.patch.type !== undefined && !before.system.actorType(input.patch.type)) {
        throw badRequest('Tipo de ator desconhecido neste sistema');
      }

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
        // Posse também decide quem usa os tokens do ator como fonte de visão.
        await emitSceneVisibility(
          kit,
          s.campaign,
          s.campaign.activeSceneId,
          (t) => t.actorId === actor.id,
        );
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
      kit.events.emit(s.campaign.id, 'actor.deleted', { actorId }, { kind: 'gm' });
      // RN-037: os tokens continuam na cena, só perdem o vínculo (FK set null).
      if (linked.length) {
        const viewers = await campaignViewers(kit, s.campaign.id);
        const empty = await loadSheetContext(ctx, s.campaign, []);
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
      const config = sc.system.cfgFor(actor.type);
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
        // O inventário vai junto com os valores (RN-038).
        const owned = input.include.values ? (sc.items.get(actor.id) ?? []) : [];
        if (owned.length) {
          await tx.insert(items).values(
            owned.map((i) => ({
              campaignId: i.campaignId,
              actorId: res.insertId,
              type: i.type,
              name: i.name,
              imageAssetId: i.imageAssetId,
              data: i.data,
              quantity: i.quantity,
              slot: i.slot,
              sort: i.sort,
            })),
          );
        }
        return res.insertId;
      });
      const after = await reloadCtx(s, id);
      await emitActorChange(kit, s.campaign.id, id, null, after);
      const copy = after.actors.get(id)!;
      kit.events.emit(
        s.campaign.id,
        'actor.created',
        { actorId: id, name: copy.name, type: copy.type },
        { kind: 'gm' },
      );
      return toActorDto(after, copy, viewerOf(s))!;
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
      const target = await loadSheetTarget(kit, s, input);
      if (target.level !== 'owner') throw forbidden('Só donos editam a ficha');
      assertSystemWritable(target.sc.system);
      let changes: ReturnType<typeof validateSheetChanges>;
      try {
        changes = validateSheetChanges(target.cfg, input.changes, { allowNull: !!target.token });
      } catch (err) {
        if (err instanceof SheetError) throw badRequest(err.message, { path: err.path });
        throw err;
      }
      assertWritablePaths(target, s, Object.keys(changes));
      return writeSheet(kit, s, target, changes);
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
      const { sc, level, actor } = await loadActor(s, actorId);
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
      return projectHistory(sc.system.cfgFor(actor.type), entries, level, s.role === 'gm');
    },
  );

  // ---------- Sistema da campanha ----------

  handle(kit, socket, 'system:get', z.object({}), { needsCampaign: true }, async (_i, s) =>
    systemFor((await loadCampaignSystem(ctx, s.campaign)).state, viewerOf(s)),
  );

  /** Grava a personalização do sistema atual (escrita otimista pela versão). */
  async function saveCampaignConfig(
    s: Session,
    expected: number,
    change: (cfg: { fields?: unknown; settings?: Record<string, SheetValue> }) => object,
  ): Promise<SystemStateDto> {
    const campaignId = s.campaign.id;
    const systemId = s.campaign.systemId;
    const ok = await ctx.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(systemConfigs)
        .where(and(eq(systemConfigs.campaignId, campaignId), eq(systemConfigs.systemId, systemId)))
        .for('update');
      const current = row?.version ?? 1;
      if (current !== expected) return false;
      const { config } = await loadCampaignConfig(tx, campaignId, systemId);
      const next = { ...config, ...change(config) };
      if (row) {
        await tx
          .update(systemConfigs)
          .set({ config: next, version: current + 1 })
          .where(
            and(eq(systemConfigs.campaignId, campaignId), eq(systemConfigs.systemId, systemId)),
          );
      } else {
        await tx
          .insert(systemConfigs)
          .values({ campaignId, systemId, config: next, version: current + 1 });
      }
      return true;
    });
    const system = await loadCampaignSystem(ctx, s.campaign);
    if (!ok) throw conflict('O sistema foi alterado por outra pessoa', { current: system.state });
    // Cada um recebe a visão que pode ter e recarrega atores e tokens.
    await emitSystemUpdated(kit, s.campaign);
    return system.state;
  }

  // Campos da ficha, só em sistemas personalizáveis ("Simples").
  handle(
    kit,
    socket,
    'system:update',
    UpdateSystemSchema,
    { needsCampaign: true, write: true, gmOnly: true },
    async (input, s): Promise<SystemStateDto> => {
      const system = await loadCampaignSystem(ctx, s.campaign);
      assertSystemWritable(system);
      if (!system.state.customizable) {
        throw badRequest('Os campos deste sistema são definidos pelo próprio sistema');
      }
      return saveCampaignConfig(s, input.version, () => ({ fields: input.config.fields }));
    },
  );

  // Configurações declaradas pelo sistema (RN-021).
  handle(
    kit,
    socket,
    'system:settings',
    UpdateSystemSettingsSchema,
    { needsCampaign: true, write: true, gmOnly: true },
    async (input, s): Promise<SystemStateDto> => {
      const system = await loadCampaignSystem(ctx, s.campaign);
      assertSystemWritable(system);
      const defs = new Map(system.state.settingsDef.map((d) => [d.key, d]));
      for (const [key, value] of Object.entries(input.settings)) {
        const def = defs.get(key);
        if (!def) throw badRequest(`Configuração desconhecida '${key}'`);
        if (typeof value !== def.type) throw badRequest(`'${key}' precisa ser ${def.type}`);
      }
      return saveCampaignConfig(s, input.version, (cfg) => ({
        settings: { ...cfg.settings, ...input.settings },
      }));
    },
  );
}
