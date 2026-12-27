/** Modo teatro: a mesa sem grade que abre toda campanha. */
import { and, asc, eq } from 'drizzle-orm';
import { THEATER_SCENE, type SeatDto } from '@vttrpg/shared';
import type { Database } from '../db/client.js';
import { actorOwnership, actors, campaignMembers, sceneFloors, scenes } from '../db/schema.js';
import { assetUrl } from '../http/asset-routes.js';
import { badRequest } from '../http/errors.js';
import type { SceneRow } from './dto.js';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Valores de uma cena de teatro nova (sem grade, tamanho fixo, fundo de mesa). */
export const theaterSceneValues = (campaignId: number, name: string, sort: number) => ({
  campaignId,
  name,
  kind: 'theater' as const,
  sort,
  width: THEATER_SCENE.width,
  height: THEATER_SCENE.height,
  gridSize: THEATER_SCENE.gridSize,
  gridType: THEATER_SCENE.gridType,
  background: THEATER_SCENE.background,
});

/** Cria uma mesa com o seu único andar; devolve o id da cena. */
export async function createTheaterScene(
  db: Database | Tx,
  campaignId: number,
  name: string,
  sort = 0,
): Promise<number> {
  const [res] = await db.insert(scenes).values(theaterSceneValues(campaignId, name, sort));
  await db.insert(sceneFloors).values({ sceneId: res.insertId, name, sort: 0 });
  return res.insertId;
}

/** Na mesa não há névoa nem visão dinâmica: nada fica escondido no escuro. */
export function assertNoDarkness(scene: Pick<SceneRow, 'kind'>, enabling: boolean): void {
  if (scene.kind === 'theater' && enabling) {
    throw badRequest('A mesa (modo teatro) não tem névoa nem visão dinâmica');
  }
}

/**
 * Personagem de cada jogador à mesa: o escolhido, ou o primeiro ator de que
 * ele é dono. Nome e retrato vão para todos, como uma miniatura na mesa.
 */
export async function loadSeats(db: Database, campaignId: number): Promise<Map<number, SeatDto>> {
  const [members, actorRows, owned] = await Promise.all([
    db
      .select({ userId: campaignMembers.userId, seatActorId: campaignMembers.seatActorId })
      .from(campaignMembers)
      .where(and(eq(campaignMembers.campaignId, campaignId), eq(campaignMembers.role, 'player'))),
    db
      .select({ id: actors.id, name: actors.name, imageAssetId: actors.imageAssetId })
      .from(actors)
      .where(eq(actors.campaignId, campaignId))
      .orderBy(asc(actors.id)),
    db
      .select({ actorId: actorOwnership.actorId, userId: actorOwnership.userId })
      .from(actorOwnership)
      .innerJoin(actors, eq(actors.id, actorOwnership.actorId))
      .where(and(eq(actors.campaignId, campaignId), eq(actorOwnership.level, 'owner')))
      .orderBy(asc(actorOwnership.actorId)),
  ]);
  const byId = new Map(actorRows.map((a) => [a.id, a]));
  const seats = new Map<number, SeatDto>();
  for (const m of members) {
    const id = m.seatActorId ?? owned.find((o) => o.userId === m.userId)?.actorId;
    const actor = id ? byId.get(id) : undefined;
    if (!actor) continue;
    seats.set(m.userId, {
      actorId: actor.id,
      name: actor.name,
      imageUrl: actor.imageAssetId ? assetUrl(actor.imageAssetId) : null,
    });
  }
  return seats;
}
