/**
 * Andares, paredes, portas e luzes (RN-073/RN-074). Só o mestre edita;
 * jogadores abrem e fecham portas que alcançam.
 */
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import {
  CreateFloorSchema,
  CreateLightSchema,
  CreateWallsSchema,
  DeleteWallsSchema,
  DoorToggleSchema,
  MAX_FLOORS,
  MAX_LIGHTS_PER_SCENE,
  MAX_WALLS_PER_SCENE,
  UpdateFloorSchema,
  UpdateLightSchema,
  UpdateWallSchema,
  canSeeScene,
  toSightToken,
  type FloorDto,
  type LightDto,
  type WallDto,
} from '@vttrpg/shared';
import { canReachDoor } from '@vttrpg/vision';
import { z } from 'zod';
import { lights, sceneFloors, walls } from '../db/schema.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../http/errors.js';
import { toFloorDto, toLightDto, toWallDto, type FloorRow } from '../services/dto.js';
import { loadSceneSnapshot, sightOf, visionSources } from '../services/vision.js';
import {
  emitLights,
  emitLightsDeleted,
  emitSceneVisibility,
  emitWalls,
  emitWallsDeleted,
} from './emit.js';
import { handle, sceneAudience, type Kit, type Session } from './kit.js';
import { assertCampaignAsset, emitSceneUpdated, loadScene } from './scene-handlers.js';
import type { IoSocket } from './types.js';

const Id = z.number().int().positive();
const gmWrite = { needsCampaign: true, write: true, gmOnly: true } as const;

export function registerGeometryHandlers(kit: Kit, socket: IoSocket): void {
  const { ctx, io } = kit;

  async function loadFloor(s: Session, sceneId: number, floorId: number): Promise<FloorRow> {
    await loadScene(kit, s.campaign.id, sceneId);
    const floor = await ctx.db.query.sceneFloors.findFirst({
      where: and(eq(sceneFloors.id, floorId), eq(sceneFloors.sceneId, sceneId)),
    });
    if (!floor) throw badRequest('Andar não pertence a esta cena');
    return floor;
  }

  async function floorById(s: Session, floorId: number): Promise<FloorRow> {
    const floor = await ctx.db.query.sceneFloors.findFirst({ where: eq(sceneFloors.id, floorId) });
    if (!floor) throw notFound('Andar não encontrado');
    await loadScene(kit, s.campaign.id, floor.sceneId);
    return floor;
  }

  // ---------- Andares (RN-074) ----------

  handle(kit, socket, 'floor:create', CreateFloorSchema, gmWrite, async (input, s) => {
    const scene = await loadScene(kit, s.campaign.id, input.sceneId);
    await assertCampaignAsset(kit, s.campaign.id, input.mapAssetId);
    const rows = await ctx.db
      .select({ sort: sceneFloors.sort })
      .from(sceneFloors)
      .where(eq(sceneFloors.sceneId, scene.id));
    if (rows.length >= MAX_FLOORS) {
      throw new AppError(422, 'too_many_floors', `Limite de ${MAX_FLOORS} andares por cena`);
    }
    const [res] = await ctx.db.insert(sceneFloors).values({
      sceneId: scene.id,
      name: input.name,
      sort: Math.max(-1, ...rows.map((r) => r.sort)) + 1,
      mapAssetId: input.mapAssetId,
    });
    await emitSceneUpdated(kit, s.campaign, scene);
    const floor = (await ctx.db.query.sceneFloors.findFirst({
      where: eq(sceneFloors.id, res.insertId),
    }))!;
    return toFloorDto(floor) satisfies FloorDto;
  });

  handle(kit, socket, 'floor:update', UpdateFloorSchema, gmWrite, async (input, s) => {
    const before = await floorById(s, input.id);
    if (input.patch.mapAssetId !== undefined) {
      await assertCampaignAsset(kit, s.campaign.id, input.patch.mapAssetId);
    }
    const [res] = await ctx.db
      .update(sceneFloors)
      .set({ ...input.patch, version: sql`${sceneFloors.version} + 1` })
      .where(and(eq(sceneFloors.id, before.id), eq(sceneFloors.version, input.version)));
    const after = await floorById(s, input.id);
    if (res.affectedRows === 0) {
      throw conflict('O andar foi alterado por outra pessoa', { current: toFloorDto(after) });
    }
    await emitSceneUpdated(kit, s.campaign, await loadScene(kit, s.campaign.id, after.sceneId));
    return toFloorDto(after);
  });

  // Apaga o andar com tudo o que está nele (tokens, paredes e luzes, em cascata).
  handle(kit, socket, 'floor:delete', z.object({ floorId: Id }), gmWrite, async (input, s) => {
    const floor = await floorById(s, input.floorId);
    const [{ n }] = (await ctx.db
      .select({ n: count() })
      .from(sceneFloors)
      .where(eq(sceneFloors.sceneId, floor.sceneId))) as [{ n: number }];
    if (n <= 1) throw badRequest('A cena precisa de pelo menos um andar');
    await ctx.db.delete(sceneFloors).where(eq(sceneFloors.id, floor.id));
    await emitSceneUpdated(kit, s.campaign, await loadScene(kit, s.campaign.id, floor.sceneId));
    await emitSceneVisibility(kit, s.campaign, floor.sceneId);
    return { floorId: floor.id };
  });

  // ---------- Paredes e portas ----------

  handle(kit, socket, 'wall:create', CreateWallsSchema, gmWrite, async (input, s) => {
    const floor = await loadFloor(s, input.sceneId, input.floorId);
    const [{ n }] = (await ctx.db
      .select({ n: count() })
      .from(walls)
      .where(eq(walls.sceneId, input.sceneId))) as [{ n: number }];
    if (n + input.walls.length > MAX_WALLS_PER_SCENE) {
      throw new AppError(
        422,
        'too_many_walls',
        `Limite de ${MAX_WALLS_PER_SCENE} paredes por cena`,
      );
    }
    const ids = await ctx.db.transaction(async (tx) => {
      const out: number[] = [];
      for (const w of input.walls) {
        const [res] = await tx.insert(walls).values({
          sceneId: input.sceneId,
          floorId: floor.id,
          ...w,
          doorState: w.door && w.door !== 'none' ? (w.doorState ?? 'closed') : 'closed',
        });
        out.push(res.insertId);
      }
      return out;
    });
    const rows = await ctx.db
      .select()
      .from(walls)
      .where(inArray(walls.id, ids))
      .orderBy(asc(walls.id));
    emitWalls(kit, s.campaign, input.sceneId, rows);
    await emitSceneVisibility(kit, s.campaign, input.sceneId);
    return rows.map((w) => toWallDto(w, { userId: s.userId, role: s.role })) satisfies WallDto[];
  });

  async function loadWall(s: Session, wallId: number) {
    const wall = await ctx.db.query.walls.findFirst({ where: eq(walls.id, wallId) });
    if (!wall) throw notFound('Parede não encontrada');
    const scene = await loadScene(kit, s.campaign.id, wall.sceneId);
    if (!canSeeScene(scene.id, s.campaign.activeSceneId, { userId: s.userId, role: s.role })) {
      throw notFound('Parede não encontrada');
    }
    return wall;
  }

  handle(kit, socket, 'wall:update', UpdateWallSchema, gmWrite, async (input, s) => {
    const before = await loadWall(s, input.id);
    const [res] = await ctx.db
      .update(walls)
      .set({ ...input.patch, version: sql`${walls.version} + 1` })
      .where(and(eq(walls.id, before.id), eq(walls.version, input.version)));
    const after = (await ctx.db.query.walls.findFirst({ where: eq(walls.id, before.id) }))!;
    const viewer = { userId: s.userId, role: s.role };
    if (res.affectedRows === 0) {
      throw conflict('A parede foi alterada por outra pessoa', {
        current: toWallDto(after, viewer),
      });
    }
    emitWalls(kit, s.campaign, after.sceneId, [after]);
    await emitSceneVisibility(kit, s.campaign, after.sceneId);
    return toWallDto(after, viewer);
  });

  handle(kit, socket, 'wall:delete', DeleteWallsSchema, gmWrite, async (input, s) => {
    await loadScene(kit, s.campaign.id, input.sceneId);
    const where =
      'ids' in input
        ? and(eq(walls.sceneId, input.sceneId), inArray(walls.id, input.ids))
        : and(eq(walls.sceneId, input.sceneId), eq(walls.floorId, input.floorId));
    const rows = await ctx.db.select({ id: walls.id }).from(walls).where(where);
    const ids = rows.map((r) => r.id);
    if (ids.length) await ctx.db.delete(walls).where(inArray(walls.id, ids));
    emitWallsDeleted(kit, s.campaign, input.sceneId, ids);
    await emitSceneVisibility(kit, s.campaign, input.sceneId);
    return { ids };
  });

  // Mestre abre, fecha e tranca. Jogador abre e fecha uma porta comum, não
  // trancada, que uma fonte de visão dele enxerga (RN-076: interação).
  handle(
    kit,
    socket,
    'door:toggle',
    DoorToggleSchema,
    { needsCampaign: true, write: true },
    async (input, s) => {
      const viewer = { userId: s.userId, role: s.role };
      const wall = await loadWall(s, input.wallId);
      if (wall.door === 'none') throw badRequest('Isto não é uma porta');
      if (s.role !== 'gm') {
        if (s.role !== 'player' || wall.door === 'secret')
          throw forbidden('Você não pode usar esta porta');
        if (wall.doorState === 'locked')
          throw new AppError(423, 'door_locked', 'A porta está trancada');
        if (input.state === 'locked') throw forbidden('Só o mestre tranca portas');
        const snap = await loadSceneSnapshot(ctx, s.campaign, wall.sceneId);
        const sources = visionSources(snap, viewer).map((t) => toSightToken(snap.scene, t));
        if (!canReachDoor(sightOf(snap), sources, wall, wall.floorId)) {
          throw forbidden('Nenhum dos seus tokens enxerga esta porta');
        }
      }
      if (wall.doorState === input.state) return toWallDto(wall, viewer);
      await ctx.db
        .update(walls)
        .set({ doorState: input.state, version: sql`${walls.version} + 1` })
        .where(eq(walls.id, wall.id));
      const after = (await ctx.db.query.walls.findFirst({ where: eq(walls.id, wall.id) }))!;
      emitWalls(kit, s.campaign, after.sceneId, [after]);
      await emitSceneVisibility(kit, s.campaign, after.sceneId);
      return toWallDto(after, viewer);
    },
  );

  // ---------- Luzes ----------

  handle(kit, socket, 'light:create', CreateLightSchema, gmWrite, async (input, s) => {
    const floor = await loadFloor(s, input.sceneId, input.floorId);
    const [{ n }] = (await ctx.db
      .select({ n: count() })
      .from(lights)
      .where(eq(lights.sceneId, input.sceneId))) as [{ n: number }];
    if (n >= MAX_LIGHTS_PER_SCENE) {
      throw new AppError(
        422,
        'too_many_lights',
        `Limite de ${MAX_LIGHTS_PER_SCENE} luzes por cena`,
      );
    }
    const { sceneId, ...fields } = input;
    const [res] = await ctx.db.insert(lights).values({ ...fields, sceneId, floorId: floor.id });
    const row = (await ctx.db.query.lights.findFirst({ where: eq(lights.id, res.insertId) }))!;
    emitLights(kit, s.campaign, sceneId, [row]);
    await emitSceneVisibility(kit, s.campaign, sceneId);
    return toLightDto(row) satisfies LightDto;
  });

  async function loadLight(s: Session, lightId: number) {
    const light = await ctx.db.query.lights.findFirst({ where: eq(lights.id, lightId) });
    if (!light) throw notFound('Luz não encontrada');
    await loadScene(kit, s.campaign.id, light.sceneId);
    return light;
  }

  handle(kit, socket, 'light:update', UpdateLightSchema, gmWrite, async (input, s) => {
    const before = await loadLight(s, input.id);
    const [res] = await ctx.db
      .update(lights)
      .set({ ...input.patch, version: sql`${lights.version} + 1` })
      .where(and(eq(lights.id, before.id), eq(lights.version, input.version)));
    const after = (await ctx.db.query.lights.findFirst({ where: eq(lights.id, before.id) }))!;
    if (res.affectedRows === 0) {
      throw conflict('A luz foi alterada por outra pessoa', { current: toLightDto(after) });
    }
    emitLights(kit, s.campaign, after.sceneId, [after]);
    await emitSceneVisibility(kit, s.campaign, after.sceneId);
    return toLightDto(after);
  });

  handle(kit, socket, 'light:delete', z.object({ lightId: Id }), gmWrite, async (input, s) => {
    const light = await loadLight(s, input.lightId);
    await ctx.db.delete(lights).where(eq(lights.id, light.id));
    emitLightsDeleted(kit, s.campaign, light.sceneId, [light.id]);
    await emitSceneVisibility(kit, s.campaign, light.sceneId);
    return { lightId: light.id };
  });

  // ---------- Exploração ----------

  handle(kit, socket, 'exploration:reset', z.object({ sceneId: Id }), gmWrite, async (input, s) => {
    await loadScene(kit, s.campaign.id, input.sceneId);
    io.to(sceneAudience(s.campaign, input.sceneId)).emit('exploration:reset', {
      sceneId: input.sceneId,
    });
    return { sceneId: input.sceneId };
  });
}
