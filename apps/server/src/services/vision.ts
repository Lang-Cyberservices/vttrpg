/**
 * Projeção por visão (RN-073): o que cada espectador vê de uma cena. Usa a
 * mesma regra de `@vttrpg/vision` que o cliente desenha, então um token que
 * não aparece na tela também não sai do servidor.
 */
import { and, asc, eq } from 'drizzle-orm';
import {
  WorldCache,
  buildSight,
  canSeeToken,
  isVisionSource,
  sceneHidesTokens,
  toSightToken,
  type Viewer,
} from '@vttrpg/shared';
import { visibleTokenIds, type SightInput, type SightToken } from '@vttrpg/vision';
import type { AppContext } from '../context.js';
import type { Database } from '../db/client.js';
import { lights, sceneFloors, scenes, tokens, walls } from '../db/schema.js';
import { notFound } from '../http/errors.js';
import { actorLevel, isPartyToken, loadSheetContext, type SheetContext } from './actors.js';
import type { FloorRow, LightRow, SceneRow, TokenRow, WallRow } from './dto.js';
import type { CampaignRow } from './membership.js';

/** Triangulações por (cena, andar, paredes), divididas entre todos os espectadores. */
const worlds = new WorldCache(128);

export interface SceneSnapshot {
  scene: SceneRow;
  floors: FloorRow[];
  tokens: TokenRow[];
  walls: WallRow[];
  lights: LightRow[];
  /** Atores de todos os tokens da cena (posse decide as fontes de visão). */
  sc: SheetContext;
}

export async function loadFloors(db: Database, sceneId: number): Promise<FloorRow[]> {
  return db
    .select()
    .from(sceneFloors)
    .where(eq(sceneFloors.sceneId, sceneId))
    .orderBy(asc(sceneFloors.sort), asc(sceneFloors.id));
}

export async function loadSceneSnapshot(
  ctx: AppContext,
  campaign: CampaignRow,
  sceneId: number,
): Promise<SceneSnapshot> {
  const scene = await ctx.db.query.scenes.findFirst({
    where: and(eq(scenes.id, sceneId), eq(scenes.campaignId, campaign.id)),
  });
  if (!scene) throw notFound('Cena não encontrada');
  const [floors, tokenRows, wallRows, lightRows] = await Promise.all([
    loadFloors(ctx.db, sceneId),
    ctx.db.select().from(tokens).where(eq(tokens.sceneId, sceneId)).orderBy(asc(tokens.id)),
    ctx.db.select().from(walls).where(eq(walls.sceneId, sceneId)).orderBy(asc(walls.id)),
    ctx.db.select().from(lights).where(eq(lights.sceneId, sceneId)).orderBy(asc(lights.id)),
  ]);
  const sc = await loadSheetContext(
    ctx,
    campaign,
    tokenRows.map((t) => t.actorId),
  );
  return { scene, floors, tokens: tokenRows, walls: wallRows, lights: lightRows, sc };
}

export function sightOf(snap: SceneSnapshot): SightInput {
  return buildSight(snap.scene, snap.walls, snap.lights, snap.tokens, worlds);
}

/**
 * Fontes de visão do espectador. Jogador: os tokens que controla. Observador:
 * os do grupo (tokens que algum jogador controla).
 */
export function visionSources(snap: SceneSnapshot, viewer: Viewer): TokenRow[] {
  if (viewer.role === 'observer') {
    return snap.tokens.filter((t) => t.vision.enabled && isPartyToken(t, snap.sc));
  }
  return snap.tokens.filter((t) =>
    isVisionSource(t, viewer, actorLevel(snap.sc, t.actorId, viewer)),
  );
}

/** Tokens que o espectador sempre vê: os que controla (observador: os do grupo). */
function ownTokenIds(snap: SceneSnapshot, viewer: Viewer): Set<number> {
  const out = new Set<number>();
  for (const t of snap.tokens) {
    if (t.layer === 'gm') continue;
    const own =
      viewer.role === 'observer'
        ? isPartyToken(t, snap.sc)
        : t.controlledBy.includes(viewer.userId) ||
          actorLevel(snap.sc, t.actorId, viewer) === 'owner';
    if (own) out.add(t.id);
  }
  return out;
}

/** Tokens da cena que o espectador recebe, já filtrados por camada, névoa e visão. */
export function visibleTokens(
  snap: SceneSnapshot,
  viewer: Viewer,
  sight: SightInput = sightOf(snap),
): TokenRow[] {
  const base = snap.tokens.filter((t) => canSeeToken(t, viewer));
  if (viewer.role === 'gm' || !sceneHidesTokens(snap.scene)) return base;
  const toSight = (t: TokenRow): SightToken => toSightToken(snap.scene, t);
  const ids = visibleTokenIds(
    sight,
    base.map(toSight),
    visionSources(snap, viewer).map(toSight),
    ownTokenIds(snap, viewer),
  );
  return base.filter((t) => ids.has(t.id));
}
