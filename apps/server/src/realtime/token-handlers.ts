import { and, eq, sql } from 'drizzle-orm';
import {
  CreateTokenSchema,
  UpdateTokenSchema,
  canEditToken,
  canSeeScene,
  canSeeToken,
  sheetPaths,
  type TokenDto,
} from '@vttrpg/shared';
import { z } from 'zod';
import { actors, assets, campaignMembers, tokens } from '../db/schema.js';
import { badRequest, conflict, forbidden, notFound } from '../http/errors.js';
import { actorLevel, loadSheetContext, toTokenDto, type SheetContext } from '../services/actors.js';
import { emitTokenChange } from './emit.js';
import { handle, type Kit, type Session } from './kit.js';
import { loadScene } from './scene-handlers.js';
import type { IoSocket } from './types.js';

const Id = z.number().int().positive();

export function registerTokenHandlers(kit: Kit, socket: IoSocket): void {
  const { ctx } = kit;

  async function validateRefs(
    s: Session,
    refs: {
      imageAssetId?: number | null;
      controlledBy?: number[];
      actorId?: number | null;
      bars?: (string | null | undefined)[];
    },
    sc: SheetContext,
    /** Ator que o token vai representar (as barras são campos dele). */
    targetActorId: number | null,
  ) {
    if (refs.imageAssetId) {
      const asset = await ctx.db.query.assets.findFirst({
        where: and(eq(assets.id, refs.imageAssetId), eq(assets.campaignId, s.campaign.id)),
      });
      if (!asset) throw badRequest('Imagem não pertence a esta campanha');
    }
    if (refs.controlledBy?.length) {
      const members = await ctx.db
        .select({ userId: campaignMembers.userId })
        .from(campaignMembers)
        .where(eq(campaignMembers.campaignId, s.campaign.id));
      const ids = new Set(members.map((m) => m.userId));
      if (!refs.controlledBy.every((id) => ids.has(id))) {
        throw badRequest('controlledBy contém usuários fora da campanha');
      }
    }
    if (refs.actorId) {
      const actor = await ctx.db.query.actors.findFirst({
        where: and(eq(actors.id, refs.actorId), eq(actors.campaignId, s.campaign.id)),
      });
      if (!actor) throw badRequest('Ator não pertence a esta campanha');
    }
    const bars = (refs.bars ?? []).filter(Boolean);
    if (bars.length === 0) return;
    const target = targetActorId
      ? (sc.actors.get(targetActorId) ??
        (await ctx.db.query.actors.findFirst({ where: eq(actors.id, targetActorId) })))
      : undefined;
    const paths = sheetPaths(sc.system.cfgFor(target?.type ?? ''));
    for (const bar of bars) {
      if (paths.get(`${bar}.value`)?.field.type !== 'resource') {
        throw badRequest(`Barra '${bar}' precisa ser um recurso da ficha`);
      }
    }
  }

  async function loadToken(s: Session, tokenId: number) {
    const row = await ctx.db.query.tokens.findFirst({ where: eq(tokens.id, tokenId) });
    if (!row) throw notFound('Token não encontrado');
    // Garante que o token é de uma cena desta campanha.
    const scene = await loadScene(kit, s.campaign.id, row.sceneId);
    const viewer = { userId: s.userId, role: s.role };
    if (!canSeeScene(scene.id, s.campaign.activeSceneId, viewer) || !canSeeToken(row, viewer)) {
      throw notFound('Token não encontrado');
    }
    const sc = await loadSheetContext(ctx, s.campaign, [row.actorId]);
    return { row, scene, sc, level: actorLevel(sc, row.actorId, viewer) };
  }

  const reload = async (id: number) =>
    (await ctx.db.query.tokens.findFirst({ where: eq(tokens.id, id) }))!;

  // Mestre cria qualquer token. Jogador pode colocar na cena ativa um token de
  // ator do qual é dono (RN-037: o token é só a representação do ator).
  handle(
    kit,
    socket,
    'token:create',
    CreateTokenSchema,
    { needsCampaign: true, write: true },
    async (input, s): Promise<TokenDto> => {
      const viewer = { userId: s.userId, role: s.role };
      const scene = await loadScene(kit, s.campaign.id, input.sceneId);
      const sc = await loadSheetContext(ctx, s.campaign, [input.actorId]);
      const actor = input.actorId ? sc.actors.get(input.actorId) : undefined;
      if (input.actorId && !actor) throw badRequest('Ator não pertence a esta campanha');

      if (s.role !== 'gm') {
        if (s.role !== 'player' || !actor || actorLevel(sc, actor.id, viewer) !== 'owner') {
          throw forbidden('Só o mestre cria tokens; jogadores colocam tokens dos seus atores');
        }
        if (scene.id !== s.campaign.activeSceneId) throw forbidden('Só na cena ativa');
      }
      const gm = s.role === 'gm';
      const actorType = actor ? sc.system.actorType(actor.type) : undefined;
      const firstResource = actorType?.fields.find((f) => f.type === 'resource')?.key ?? null;
      const values = {
        sceneId: scene.id,
        name: input.name ?? actor?.name ?? '',
        imageAssetId: (gm ? input.imageAssetId : undefined) ?? actor?.imageAssetId ?? null,
        x: input.x,
        y: input.y,
        width: input.width ?? 1,
        height: input.height ?? 1,
        layer: gm ? (input.layer ?? 'tokens') : 'tokens',
        color: input.color ?? '#7c3aed',
        controlledBy: gm ? (input.controlledBy ?? []) : [],
        actorId: actor?.id ?? null,
        // O sistema diz quem nasce vinculado: PJs sim; criaturas não (10 goblins, 10 PVs).
        actorLink: (gm ? input.actorLink : undefined) ?? actorType?.defaultLink ?? false,
        bar1: (gm ? input.bar1 : undefined) ?? (actor ? firstResource : null),
        bar2: gm ? (input.bar2 ?? null) : null,
      } as const;
      if (!values.name) throw badRequest('Dê um nome ao token');
      await validateRefs(
        s,
        {
          imageAssetId: values.imageAssetId,
          controlledBy: values.controlledBy,
          bars: [values.bar1, values.bar2],
        },
        sc,
        values.actorId,
      );
      const [res] = await ctx.db.insert(tokens).values(values);
      const row = await reload(res.insertId);
      await emitTokenChange(kit, s.campaign, scene.id, null, row, sc);
      return toTokenDto(row, sc, viewer);
    },
  );

  // Mover/editar com escrita otimista (RNF-005): versão desatualizada é rejeitada
  // e o ack devolve o estado atual para o cliente se corrigir.
  handle(
    kit,
    socket,
    'token:update',
    UpdateTokenSchema,
    { needsCampaign: true, write: true },
    async (input, s): Promise<TokenDto> => {
      const viewer = { userId: s.userId, role: s.role };
      const fields = Object.keys(input.patch);
      if (fields.length === 0) throw badRequest('Nada para alterar');
      const { row: before, scene, sc, level } = await loadToken(s, input.id);
      if (!canEditToken(before, viewer, fields, level)) {
        throw forbidden('Você não pode alterar este token');
      }
      const { imageAssetId, controlledBy, actorId, bar1, bar2 } = input.patch;
      await validateRefs(
        s,
        { imageAssetId, controlledBy, actorId, bars: [bar1, bar2] },
        sc,
        actorId !== undefined ? actorId : before.actorId,
      );

      const [res] = await ctx.db
        .update(tokens)
        .set({ ...input.patch, version: sql`${tokens.version} + 1` })
        .where(and(eq(tokens.id, input.id), eq(tokens.version, input.version)));
      const after = await reload(input.id);
      const afterSc =
        after.actorId === before.actorId
          ? sc
          : await loadSheetContext(ctx, s.campaign, [before.actorId, after.actorId]);
      if (res.affectedRows === 0) {
        throw conflict('O token foi alterado por outra pessoa', {
          current: toTokenDto(after, afterSc, viewer),
        });
      }
      await emitTokenChange(kit, s.campaign, scene.id, before, after, afterSc);
      return toTokenDto(after, afterSc, viewer);
    },
  );

  handle(
    kit,
    socket,
    'token:delete',
    z.object({ tokenId: Id }),
    { needsCampaign: true, write: true, gmOnly: true },
    async ({ tokenId }, s) => {
      const { row, scene, sc } = await loadToken(s, tokenId);
      await ctx.db.delete(tokens).where(eq(tokens.id, tokenId));
      await emitTokenChange(kit, s.campaign, scene.id, row, null, sc);
      return { tokenId };
    },
  );
}
