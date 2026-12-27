/**
 * Entrega por espectador. Fichas e tokens não vinculados são recortados para
 * cada pessoa (RN-005/RN-006), então o mesmo evento sai diferente para cada
 * uma. Os papéis vêm do banco, não do estado do socket.
 */
import { and, eq } from 'drizzle-orm';
import { canSeeScene, canSeeToken, sceneHidesTokens, type Viewer } from '@vttrpg/shared';
import { campaignMembers, scenes, tokens } from '../db/schema.js';
import {
  actorLevel,
  loadSheetContext,
  toActorDto,
  toTokenDto,
  type SheetContext,
} from '../services/actors.js';
import {
  toLightDto,
  toWallDto,
  type LightRow,
  type TokenRow,
  type WallRow,
} from '../services/dto.js';
import type { CampaignRow } from '../services/membership.js';
import { loadCampaignSystem, systemFor } from '../services/systems.js';
import {
  loadSceneSnapshot,
  sightOf,
  visibleTokens,
  type SceneSnapshot,
} from '../services/vision.js';
import { presenceList } from './campaign-handlers.js';
import { sceneAudience, type Kit } from './kit.js';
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

/** Quem está na cena: todos se ela é a ativa, só mestres se não. */
function onScene(campaign: CampaignRow, sceneId: number, viewer: Viewer): boolean {
  return canSeeScene(sceneId, campaign.activeSceneId, viewer);
}

/**
 * Distribui a mudança de um token respeitando cena ativa, camada do mestre,
 * névoa, visão (RN-073) e a ficha recortada de tokens não vinculados.
 *
 * Com visão ou névoa ligadas, o DTO vai só para quem vê o token depois da
 * mudança, e cada jogador recebe a lista completa do que vê (`tokens:visible`):
 * o cliente descarta o resto e busca o que falta. Assim cada evento corrige o
 * estado do cliente sozinho, sem guardar nada por socket.
 */
export async function emitTokenChange(
  kit: Kit,
  campaign: CampaignRow,
  sceneId: number,
  before: TokenRow | null,
  after: TokenRow | null,
  sc?: SheetContext,
  viewers?: ViewerSockets[],
  snap?: SceneSnapshot,
): Promise<void> {
  const list = viewers ?? (await campaignViewers(kit, campaign.id));
  const scene =
    snap?.scene ?? (await kit.ctx.db.query.scenes.findFirst({ where: eq(scenes.id, sceneId) }));
  if (!scene) return;
  const hides = sceneHidesTokens(scene);
  let snapshot = snap;
  if (
    hides &&
    !snapshot &&
    list.some((v) => v.viewer.role !== 'gm' && onScene(campaign, sceneId, v.viewer))
  ) {
    snapshot = await loadSceneSnapshot(kit.ctx, campaign, sceneId);
  }
  const ctx =
    sc ??
    snapshot?.sc ??
    (await loadSheetContext(kit.ctx, campaign, [before?.actorId, after?.actorId]));
  const sight = snapshot ? sightOf(snapshot) : undefined;

  for (const { viewer, socketIds } of list) {
    if (!onScene(campaign, sceneId, viewer)) continue;
    const to = kit.io.to(socketIds);
    if (hides && viewer.role !== 'gm' && snapshot) {
      const visible = visibleTokens(snapshot, viewer, sight);
      const ids = visible.map((t) => t.id);
      if (after && ids.includes(after.id)) {
        to.emit('token:updated', { token: toTokenDto(after, ctx, viewer) });
      } else if (before) {
        to.emit('token:deleted', { sceneId, tokenId: before.id });
      }
      to.emit('tokens:visible', { sceneId, ids });
      continue;
    }
    const visibleBefore = !!before && canSeeToken(before, viewer);
    const visibleAfter = !!after && canSeeToken(after, viewer);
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
 * Algo mudou o que os jogadores enxergam na cena (paredes, portas, luzes,
 * névoa, configuração de visão, posse): cada um recebe a lista do que vê agora.
 * `resend` reenvia o DTO de tokens cujo conteúdo projetado também mudou.
 */
export async function emitSceneVisibility(
  kit: Kit,
  campaign: CampaignRow,
  sceneId: number | null,
  resend?: (t: TokenRow) => boolean,
): Promise<void> {
  if (sceneId === null) return;
  const viewers = (await campaignViewers(kit, campaign.id)).filter(
    (v) => onScene(campaign, sceneId, v.viewer) && (v.viewer.role !== 'gm' || resend),
  );
  if (viewers.length === 0) return;
  const snap = await loadSceneSnapshot(kit.ctx, campaign, sceneId);
  const sight = sightOf(snap);
  for (const { viewer, socketIds } of viewers) {
    const visible = visibleTokens(snap, viewer, sight);
    const to = kit.io.to(socketIds);
    if (resend) {
      for (const t of visible) {
        if (resend(t)) to.emit('token:updated', { token: toTokenDto(t, snap.sc, viewer) });
      }
    }
    if (viewer.role !== 'gm') to.emit('tokens:visible', { sceneId, ids: visible.map((t) => t.id) });
  }
}

/** Paredes novas ou alteradas, projetadas (porta secreta) para quem está na cena. */
export function emitWalls(kit: Kit, campaign: CampaignRow, sceneId: number, rows: WallRow[]): void {
  if (rows.length === 0) return;
  const gm = rooms.gm(campaign.id);
  kit.io.to(gm).emit('wall:upserted', {
    sceneId,
    walls: rows.map((w) => toWallDto(w, { userId: 0, role: 'gm' })),
  });
  if (campaign.activeSceneId !== sceneId) return;
  kit.io
    .to(rooms.campaign(campaign.id))
    .except(gm)
    .emit('wall:upserted', {
      sceneId,
      walls: rows.map((w) => toWallDto(w, { userId: 0, role: 'player' })),
    });
}

export function emitWallsDeleted(kit: Kit, campaign: CampaignRow, sceneId: number, ids: number[]) {
  if (ids.length === 0) return;
  kit.io.to(sceneAudience(campaign, sceneId)).emit('wall:deleted', { sceneId, ids });
}

/** Luzes novas ou alteradas; luz desligada some para jogadores. */
export function emitLights(
  kit: Kit,
  campaign: CampaignRow,
  sceneId: number,
  rows: LightRow[],
): void {
  if (rows.length === 0) return;
  const gm = rooms.gm(campaign.id);
  kit.io.to(gm).emit('light:upserted', { sceneId, lights: rows.map(toLightDto) });
  if (campaign.activeSceneId !== sceneId) return;
  const players = kit.io.to(rooms.campaign(campaign.id)).except(gm);
  const on = rows.filter((l) => l.enabled);
  const off = rows.filter((l) => !l.enabled);
  if (on.length) players.emit('light:upserted', { sceneId, lights: on.map(toLightDto) });
  if (off.length) players.emit('light:deleted', { sceneId, ids: off.map((l) => l.id) });
}

export function emitLightsDeleted(kit: Kit, campaign: CampaignRow, sceneId: number, ids: number[]) {
  if (ids.length === 0) return;
  kit.io.to(sceneAudience(campaign, sceneId)).emit('light:deleted', { sceneId, ids });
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
  if (await seatChanged(kit, actorId, before, after)) await emitMembers(kit, campaignId);
}

/** Donos do ator (quem pode sentar à mesa com ele). */
function ownersOf(sc: SheetContext | null, actorId: number): number[] {
  return [...(sc?.grants.get(actorId) ?? [])]
    .filter(([, level]) => level === 'owner')
    .map(([userId]) => userId)
    .sort((a, b) => a - b);
}

/**
 * A mudança mexe nos lugares à mesa (modo teatro)? Nome, retrato ou donos de
 * um ator que tem dono ou que alguém escolheu.
 */
async function seatChanged(
  kit: Kit,
  actorId: number,
  before: SheetContext | null,
  after: SheetContext | null,
): Promise<boolean> {
  const a = before?.actors.get(actorId);
  const b = after?.actors.get(actorId);
  // Apagado: sempre; criado: se já nasce com dono (jogador criou o próprio personagem).
  if (!b) return !!a;
  if (!a) return ownersOf(after, actorId).length > 0;
  const key = (sc: SheetContext, row: typeof a) =>
    JSON.stringify([row.name, row.imageAssetId, ownersOf(sc, actorId)]);
  if (key(before!, a) === key(after!, b)) return false;
  if (ownersOf(before, actorId).length || ownersOf(after, actorId).length) return true;
  const [seated] = await kit.ctx.db
    .select({ userId: campaignMembers.userId })
    .from(campaignMembers)
    .where(eq(campaignMembers.seatActorId, actorId))
    .limit(1);
  return !!seated;
}

/** Reenvia a lista de membros (presença e lugares à mesa) para a campanha. */
export async function emitMembers(kit: Kit, campaignId: number): Promise<void> {
  kit.io
    .to(rooms.campaign(campaignId))
    .emit('member:updated', { members: await presenceList(kit, campaignId) });
}

/** Reenvia os tokens não vinculados de um ator (a ficha efetiva deles mudou). */
export async function emitUnlinkedTokens(
  kit: Kit,
  campaign: CampaignRow,
  actorId: number,
  sc: SheetContext,
): Promise<void> {
  await emitActorTokens(kit, campaign, actorId, sc, false);
}

/**
 * Reenvia os tokens de um ator: os não vinculados (ficha efetiva) e, com
 * `linked`, também os vinculados (condições mostradas no token).
 */
export async function emitActorTokens(
  kit: Kit,
  campaign: CampaignRow,
  actorId: number,
  sc: SheetContext,
  linked = true,
): Promise<void> {
  const rows = await kit.ctx.db
    .select()
    .from(tokens)
    .where(and(eq(tokens.actorId, actorId), linked ? undefined : eq(tokens.actorLink, false)));
  if (rows.length === 0) return;
  const viewers = await campaignViewers(kit, campaign.id);
  const snaps = new Map<number, SceneSnapshot>();
  for (const row of rows) {
    let snap = snaps.get(row.sceneId);
    if (!snap) {
      snap = await loadSceneSnapshot(kit.ctx, campaign, row.sceneId);
      snaps.set(row.sceneId, snap);
    }
    await emitTokenChange(kit, campaign, row.sceneId, row, row, sc, viewers, snap);
  }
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
