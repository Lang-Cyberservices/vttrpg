import { and, eq, sql } from 'drizzle-orm';
import {
  CreateTokenSchema,
  UpdateTokenSchema,
  canEditToken,
  canSeeScene,
  canSeeToken,
  type TokenDto,
} from '@vttrpg/shared';
import { z } from 'zod';
import { assets, campaignMembers, tokens } from '../db/schema.js';
import { badRequest, conflict, forbidden, notFound } from '../http/errors.js';
import { toTokenDto } from '../services/dto.js';
import { emitTokenChange, handle, type Kit, type Session } from './kit.js';
import { loadScene } from './scene-handlers.js';
import type { IoSocket } from './types.js';

const Id = z.number().int().positive();

export function registerTokenHandlers(kit: Kit, socket: IoSocket): void {
  const { ctx, io } = kit;

  async function validateRefs(
    s: Session,
    imageAssetId: number | null | undefined,
    controlledBy: number[] | undefined,
  ) {
    if (imageAssetId) {
      const asset = await ctx.db.query.assets.findFirst({
        where: and(eq(assets.id, imageAssetId), eq(assets.campaignId, s.campaign.id)),
      });
      if (!asset) throw badRequest('Imagem não pertence a esta campanha');
    }
    if (controlledBy?.length) {
      const members = await ctx.db
        .select({ userId: campaignMembers.userId })
        .from(campaignMembers)
        .where(eq(campaignMembers.campaignId, s.campaign.id));
      const ids = new Set(members.map((m) => m.userId));
      if (!controlledBy.every((id) => ids.has(id))) {
        throw badRequest('controlledBy contém usuários fora da campanha');
      }
    }
  }

  async function loadToken(s: Session, tokenId: number) {
    const row = await ctx.db.query.tokens.findFirst({ where: eq(tokens.id, tokenId) });
    if (!row) throw notFound('Token não encontrado');
    // Garante que o token é de uma cena desta campanha.
    const scene = await loadScene(kit, s.campaign.id, row.sceneId);
    const viewer = { userId: s.userId, role: s.role };
    const dto = toTokenDto(row);
    if (!canSeeScene(scene.id, s.campaign.activeSceneId, viewer) || !canSeeToken(dto, viewer)) {
      throw notFound('Token não encontrado');
    }
    return { row, dto, scene };
  }

  handle(
    kit,
    socket,
    'token:create',
    CreateTokenSchema,
    { needsCampaign: true, write: true, gmOnly: true },
    async (input, s) => {
      const scene = await loadScene(kit, s.campaign.id, input.sceneId);
      await validateRefs(s, input.imageAssetId, input.controlledBy);
      const [res] = await ctx.db.insert(tokens).values({
        sceneId: scene.id,
        name: input.name,
        imageAssetId: input.imageAssetId ?? null,
        x: input.x,
        y: input.y,
        width: input.width ?? 1,
        height: input.height ?? 1,
        layer: input.layer ?? 'tokens',
        color: input.color ?? '#7c3aed',
        controlledBy: input.controlledBy ?? [],
      });
      const token = toTokenDto(
        (await ctx.db.query.tokens.findFirst({ where: eq(tokens.id, res.insertId) }))!,
      );
      emitTokenChange(io, s.campaign, scene.id, null, token);
      return token;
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
      const fields = Object.keys(input.patch);
      if (fields.length === 0) throw badRequest('Nada para alterar');
      const { dto: before, scene } = await loadToken(s, input.id);
      if (!canEditToken(before, { userId: s.userId, role: s.role }, fields)) {
        throw forbidden('Você não pode alterar este token');
      }
      await validateRefs(s, input.patch.imageAssetId, input.patch.controlledBy);

      const [res] = await ctx.db
        .update(tokens)
        .set({ ...input.patch, version: sql`${tokens.version} + 1` })
        .where(and(eq(tokens.id, input.id), eq(tokens.version, input.version)));
      const after = toTokenDto(
        (await ctx.db.query.tokens.findFirst({ where: eq(tokens.id, input.id) }))!,
      );
      if (res.affectedRows === 0) {
        throw conflict('O token foi alterado por outra pessoa', { current: after });
      }
      emitTokenChange(io, s.campaign, scene.id, before, after);
      return after;
    },
  );

  handle(
    kit,
    socket,
    'token:delete',
    z.object({ tokenId: Id }),
    { needsCampaign: true, write: true, gmOnly: true },
    async ({ tokenId }, s) => {
      const { dto, scene } = await loadToken(s, tokenId);
      await ctx.db.delete(tokens).where(eq(tokens.id, tokenId));
      emitTokenChange(io, s.campaign, scene.id, dto, null);
      return { tokenId };
    },
  );
}
