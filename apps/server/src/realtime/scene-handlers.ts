import { and, asc, eq, sql } from 'drizzle-orm';
import {
  CreateSceneSchema,
  FogOpSchema,
  MAX_FOG_OPS,
  UpdateSceneSchema,
  canSeeScene,
  canSeeToken,
  type FogState,
  type SceneStateDto,
} from '@vttrpg/shared';
import { z } from 'zod';
import { assets, campaigns, scenes, tokens } from '../db/schema.js';
import { AppError, badRequest, conflict, notFound } from '../http/errors.js';
import { toSceneDto, toSceneSummary, type SceneRow } from '../services/dto.js';
import { loadSheetContext, toTokenDto } from '../services/actors.js';
import type { CampaignRow } from '../services/membership.js';
import { handle, sceneAudience, type Kit } from './kit.js';
import { rooms } from './types.js';
import type { IoSocket } from './types.js';

const Id = z.number().int().positive();

export async function loadScene(kit: Kit, campaignId: number, sceneId: number): Promise<SceneRow> {
  const scene = await kit.ctx.db.query.scenes.findFirst({
    where: and(eq(scenes.id, sceneId), eq(scenes.campaignId, campaignId)),
  });
  if (!scene) throw notFound('Cena não encontrada');
  return scene;
}

async function assertCampaignAsset(kit: Kit, campaignId: number, assetId: number | null) {
  if (assetId === null) return null;
  const asset = await kit.ctx.db.query.assets.findFirst({
    where: and(eq(assets.id, assetId), eq(assets.campaignId, campaignId)),
  });
  if (!asset) throw badRequest('Imagem não pertence a esta campanha');
  return asset;
}

async function broadcastSceneList(kit: Kit, campaignId: number): Promise<void> {
  const rows = await kit.ctx.db
    .select()
    .from(scenes)
    .where(eq(scenes.campaignId, campaignId))
    .orderBy(asc(scenes.sort), asc(scenes.id));
  kit.io.to(rooms.gm(campaignId)).emit('scene:list', { scenes: rows.map(toSceneSummary) });
}

async function setActiveScene(kit: Kit, campaign: CampaignRow, sceneId: number | null) {
  await kit.ctx.db
    .update(campaigns)
    .set({ activeSceneId: sceneId })
    .where(eq(campaigns.id, campaign.id));
  kit.io.to(rooms.campaign(campaign.id)).emit('scene:activated', { sceneId });
}

export function registerSceneHandlers(kit: Kit, socket: IoSocket): void {
  const { ctx, io } = kit;
  const gmWrite = { needsCampaign: true, write: true, gmOnly: true } as const;

  // Estado completo de uma cena, projetado para quem pede (RN-005).
  handle(
    kit,
    socket,
    'scene:get',
    z.object({ sceneId: Id }),
    { needsCampaign: true },
    async ({ sceneId }, s) => {
      const viewer = { userId: s.userId, role: s.role };
      if (!canSeeScene(sceneId, s.campaign.activeSceneId, viewer)) {
        throw notFound('Cena não encontrada');
      }
      const scene = await loadScene(kit, s.campaign.id, sceneId);
      const rows = await ctx.db
        .select()
        .from(tokens)
        .where(eq(tokens.sceneId, sceneId))
        .orderBy(asc(tokens.id));
      const visible = rows.filter((t) => canSeeToken(t, viewer));
      const sc = await loadSheetContext(
        ctx.db,
        s.campaign.id,
        visible.map((t) => t.actorId),
      );
      const state: SceneStateDto = {
        scene: toSceneDto(scene),
        tokens: visible.map((t) => toTokenDto(t, sc, viewer)),
      };
      return state;
    },
  );

  handle(kit, socket, 'scene:create', CreateSceneSchema, gmWrite, async (input, s) => {
    const asset = await assertCampaignAsset(kit, s.campaign.id, input.mapAssetId);
    const [{ maxSort }] = (await ctx.db
      .select({ maxSort: sql<number>`COALESCE(MAX(${scenes.sort}), -1)` })
      .from(scenes)
      .where(eq(scenes.campaignId, s.campaign.id))) as [{ maxSort: number }];
    const [res] = await ctx.db.insert(scenes).values({
      campaignId: s.campaign.id,
      name: input.name,
      sort: Number(maxSort) + 1,
      mapAssetId: asset?.id ?? null,
      width: input.width ?? asset?.width ?? 2100,
      height: input.height ?? asset?.height ?? 1400,
      gridSize: input.gridSize,
    });
    const scene = (await ctx.db.query.scenes.findFirst({ where: eq(scenes.id, res.insertId) }))!;
    await broadcastSceneList(kit, s.campaign.id);
    // A primeira cena vira a ativa automaticamente.
    if (s.campaign.activeSceneId === null) await setActiveScene(kit, s.campaign, scene.id);
    return toSceneDto(scene);
  });

  handle(kit, socket, 'scene:update', UpdateSceneSchema, gmWrite, async (input, s) => {
    const before = await loadScene(kit, s.campaign.id, input.id);
    if (input.patch.mapAssetId !== undefined) {
      await assertCampaignAsset(kit, s.campaign.id, input.patch.mapAssetId);
    }
    const [res] = await ctx.db
      .update(scenes)
      .set({ ...input.patch, version: sql`${scenes.version} + 1` })
      .where(and(eq(scenes.id, before.id), eq(scenes.version, input.version)));
    const scene = await loadScene(kit, s.campaign.id, input.id);
    if (res.affectedRows === 0) {
      throw conflict('A cena foi alterada por outra pessoa', { current: toSceneDto(scene) });
    }
    const dto = toSceneDto(scene);
    io.to(sceneAudience(s.campaign, scene.id)).emit('scene:updated', { scene: dto });
    if (input.patch.name !== undefined || input.patch.sort !== undefined) {
      await broadcastSceneList(kit, s.campaign.id);
    }
    return dto;
  });

  handle(
    kit,
    socket,
    'scene:delete',
    z.object({ sceneId: Id }),
    gmWrite,
    async ({ sceneId }, s) => {
      await loadScene(kit, s.campaign.id, sceneId);
      await ctx.db.delete(scenes).where(eq(scenes.id, sceneId));
      if (s.campaign.activeSceneId === sceneId) await setActiveScene(kit, s.campaign, null);
      io.to(rooms.gm(s.campaign.id)).emit('scene:deleted', { sceneId });
      await broadcastSceneList(kit, s.campaign.id);
      return { sceneId };
    },
  );

  handle(
    kit,
    socket,
    'scene:activate',
    z.object({ sceneId: Id.nullable() }),
    gmWrite,
    async ({ sceneId }, s) => {
      if (sceneId !== null) await loadScene(kit, s.campaign.id, sceneId);
      await setActiveScene(kit, s.campaign, sceneId);
      return { sceneId };
    },
  );

  // ---------- Névoa manual (RN-073 no M1: o mestre revela/esconde áreas) ----------

  const emitFog = (campaign: CampaignRow, scene: SceneRow) =>
    io.to(sceneAudience(campaign, scene.id)).emit('fog:updated', {
      sceneId: scene.id,
      fog: scene.fog,
      version: scene.version,
    });

  handle(
    kit,
    socket,
    'fog:apply',
    z.object({ sceneId: Id, op: FogOpSchema }),
    gmWrite,
    async ({ sceneId, op }, s) => {
      const scene = await ctx.db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(scenes)
          .where(and(eq(scenes.id, sceneId), eq(scenes.campaignId, s.campaign.id)))
          .for('update');
        if (!row) throw notFound('Cena não encontrada');
        if (row.fog.ops.length >= MAX_FOG_OPS) {
          throw new AppError(
            422,
            'fog_full',
            `Limite de ${MAX_FOG_OPS} operações de névoa: reinicie a névoa`,
          );
        }
        const fog: FogState = { ...row.fog, ops: [...row.fog.ops, op] };
        await tx
          .update(scenes)
          .set({ fog, version: sql`${scenes.version} + 1` })
          .where(eq(scenes.id, sceneId));
        return { ...row, fog, version: row.version + 1 };
      });
      emitFog(s.campaign, scene);
      return { fog: scene.fog, version: scene.version };
    },
  );

  handle(
    kit,
    socket,
    'fog:set',
    z.object({
      sceneId: Id,
      enabled: z.boolean().optional(),
      reset: z.enum(['covered', 'revealed']).optional(),
    }),
    gmWrite,
    async ({ sceneId, enabled, reset }, s) => {
      const row = await loadScene(kit, s.campaign.id, sceneId);
      const fog: FogState = {
        enabled: enabled ?? row.fog.enabled,
        ops:
          reset === 'covered'
            ? []
            : reset === 'revealed'
              ? [{ t: 'reveal', x: 0, y: 0, w: row.width, h: row.height }]
              : row.fog.ops,
      };
      await ctx.db
        .update(scenes)
        .set({ fog, version: sql`${scenes.version} + 1` })
        .where(eq(scenes.id, sceneId));
      const scene = { ...row, fog, version: row.version + 1 };
      emitFog(s.campaign, scene);
      return { fog, version: scene.version };
    },
  );
}
