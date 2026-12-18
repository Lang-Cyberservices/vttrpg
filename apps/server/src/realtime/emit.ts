/**
 * Entrega por espectador. Fichas e tokens não vinculados são recortados para
 * cada pessoa (RN-005/RN-006), então o mesmo evento sai diferente para cada
 * uma. Os papéis vêm do banco, não do estado do socket.
 */
import { and, eq } from 'drizzle-orm';
import { canSeeScene, canSeeToken, type Viewer } from '@vttrpg/shared';
import { campaignMembers, tokens } from '../db/schema.js';
import {
  actorLevel,
  loadSheetContext,
  toActorDto,
  toTokenDto,
  type SheetContext,
} from '../services/actors.js';
import type { TokenRow } from '../services/dto.js';
import type { CampaignRow } from '../services/membership.js';
import { loadCampaignSystem, systemFor } from '../services/systems.js';
import type { Kit } from './kit.js';
import { rooms } from './types.js';

export interface ViewerSockets {
  viewer: Viewer;
  socketIds: string[];
}

/** Quem está conectado na campanha agora, agrupado por usuário. */
export async function campaignViewers(kit: Kit, campaignId: number): Promise<ViewerSockets[]> {
  const [sockets, members] = await Promise.all([
    kit.io.in(rooms.campaign(campaignId)).fetchSockets(),
    kit.ctx.db
      .select({ userId: campaignMembers.userId, role: campaignMembers.role })
      .from(campaignMembers)
      .where(eq(campaignMembers.campaignId, campaignId)),
  ]);
  const roles = new Map(members.map((m) => [m.userId, m.role]));
  const byUser = new Map<number, string[]>();
  for (const s of sockets) {
    if (!roles.has(s.data.userId)) continue;
    const list = byUser.get(s.data.userId) ?? [];
    list.push(s.id);
    byUser.set(s.data.userId, list);
  }
  return [...byUser].map(([userId, socketIds]) => ({
    viewer: { userId, role: roles.get(userId)! },
    socketIds,
  }));
}

/**
 * Distribui a mudança de um token respeitando cena ativa, camada do mestre e
 * a ficha recortada de tokens não vinculados.
 */
export async function emitTokenChange(
  kit: Kit,
  campaign: CampaignRow,
  sceneId: number,
  before: TokenRow | null,
  after: TokenRow | null,
  sc?: SheetContext,
  viewers?: ViewerSockets[],
): Promise<void> {
  const ctx = sc ?? (await loadSheetContext(kit.ctx, campaign, [before?.actorId, after?.actorId]));
  for (const { viewer, socketIds } of viewers ?? (await campaignViewers(kit, campaign.id))) {
    if (!canSeeScene(sceneId, campaign.activeSceneId, viewer)) continue;
    const visibleBefore = !!before && canSeeToken(before, viewer);
    const visibleAfter = !!after && canSeeToken(after, viewer);
    const to = kit.io.to(socketIds);
    if (visibleAfter) {
      to.emit(visibleBefore ? 'token:updated' : 'token:created', {
        token: toTokenDto(after!, ctx, viewer),
      });
    } else if (visibleBefore) {
      to.emit('token:deleted', { sceneId, tokenId: before!.id });
    }
  }
}

/**
 * Distribui a mudança de um ator. Quem passou a ver recebe `actor:upserted`;
 * quem deixou de ver (ou o ator foi apagado) recebe `actor:removed`.
 */
export async function emitActorChange(
  kit: Kit,
  campaignId: number,
  actorId: number,
  before: SheetContext | null,
  after: SheetContext | null,
): Promise<void> {
  const actor = after?.actors.get(actorId);
  for (const { viewer, socketIds } of await campaignViewers(kit, campaignId)) {
    const sawBefore =
      !!before?.actors.has(actorId) &&
      (viewer.role === 'gm' || actorLevel(before, actorId, viewer) !== 'none');
    const dto = actor && after ? toActorDto(after, actor, viewer) : null;
    if (dto) kit.io.to(socketIds).emit('actor:upserted', { actor: dto });
    else if (sawBefore) kit.io.to(socketIds).emit('actor:removed', { actorId });
  }
}

/** Reenvia os tokens não vinculados de um ator (a ficha efetiva deles mudou). */
export async function emitUnlinkedTokens(
  kit: Kit,
  campaign: CampaignRow,
  actorId: number,
  sc: SheetContext,
): Promise<void> {
  const rows = await kit.ctx.db
    .select()
    .from(tokens)
    .where(and(eq(tokens.actorId, actorId), eq(tokens.actorLink, false)));
  if (rows.length === 0) return;
  const viewers = await campaignViewers(kit, campaign.id);
  for (const row of rows) await emitTokenChange(kit, campaign, row.sceneId, row, row, sc, viewers);
}

/**
 * O sistema da campanha (ou a configuração dele) mudou: cada um recebe a
 * visão que pode ter e recarrega atores e cena.
 */
export async function emitSystemUpdated(kit: Kit, campaign: CampaignRow): Promise<void> {
  const system = await loadCampaignSystem(kit.ctx, campaign);
  for (const { viewer, socketIds } of await campaignViewers(kit, campaign.id)) {
    kit.io.to(socketIds).emit('system:updated', { system: systemFor(system.state, viewer) });
  }
}
