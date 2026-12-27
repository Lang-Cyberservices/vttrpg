import type {
  ChatMessageDto,
  FloorDto,
  LightDto,
  MessageAccess,
  SceneDto,
  SceneSummaryDto,
  Viewer,
  WallDto,
} from '@vttrpg/shared';
import type { chatMessages, lights, sceneFloors, scenes, tokens, walls } from '../db/schema.js';
import { assetUrl } from '../http/asset-routes.js';

export type SceneRow = typeof scenes.$inferSelect;
export type TokenRow = typeof tokens.$inferSelect;
export type MessageRow = typeof chatMessages.$inferSelect;
export type FloorRow = typeof sceneFloors.$inferSelect;
export type WallRow = typeof walls.$inferSelect;
export type LightRow = typeof lights.$inferSelect;

export const toSceneSummary = (s: SceneRow): SceneSummaryDto => ({
  id: s.id,
  name: s.name,
  sort: s.sort,
  kind: s.kind,
});

export const toFloorDto = (f: FloorRow): FloorDto => ({
  id: f.id,
  sceneId: f.sceneId,
  name: f.name,
  sort: f.sort,
  mapAssetId: f.mapAssetId,
  mapUrl: f.mapAssetId ? assetUrl(f.mapAssetId) : null,
  version: f.version,
});

/** `floors` já em ordem (sort, id). */
export const toSceneDto = (s: SceneRow, floors: FloorRow[]): SceneDto => ({
  ...toSceneSummary(s),
  campaignId: s.campaignId,
  floors: floors.map(toFloorDto),
  width: s.width,
  height: s.height,
  gridSize: s.gridSize,
  gridType: s.gridType,
  gridColor: s.gridColor,
  gridDistance: s.gridDistance,
  gridUnits: s.gridUnits,
  mapOffsetX: s.mapOffsetX,
  mapOffsetY: s.mapOffsetY,
  backgroundColor: s.backgroundColor,
  background: s.background,
  mood: s.mood,
  spotlight: s.spotlight ? { ...s.spotlight, imageUrl: assetUrl(s.spotlight.imageAssetId) } : null,
  fog: s.fog,
  vision: s.vision,
  movement: s.movement,
  version: s.version,
});

/**
 * Porta secreta fechada é só uma parede para jogadores; aberta, vira porta
 * comum (já foi descoberta).
 */
export function toWallDto(w: WallRow, viewer: Viewer): WallDto {
  const secret = w.door === 'secret' && viewer.role !== 'gm';
  return {
    id: w.id,
    sceneId: w.sceneId,
    floorId: w.floorId,
    x1: w.x1,
    y1: w.y1,
    x2: w.x2,
    y2: w.y2,
    sight: w.sight,
    move: w.move,
    door: secret ? (w.doorState === 'open' ? 'door' : 'none') : w.door,
    doorState: secret && w.doorState !== 'open' ? 'closed' : w.doorState,
    version: w.version,
  };
}

export const toLightDto = (l: LightRow): LightDto => ({
  id: l.id,
  sceneId: l.sceneId,
  floorId: l.floorId,
  x: l.x,
  y: l.y,
  bright: l.bright,
  dim: l.dim,
  color: l.color,
  alpha: l.alpha,
  enabled: l.enabled,
  version: l.version,
});

/** Luzes desligadas só existem para o mestre. */
export const canSeeLight = (l: Pick<LightRow, 'enabled'>, viewer: Viewer) =>
  viewer.role === 'gm' || l.enabled;

/** Converte a mensagem para o espectador; `redacted` remove o resultado da rolagem. */
export function toMessageDto(
  m: MessageRow,
  authorName: string,
  access: Exclude<MessageAccess, 'none'>,
): ChatMessageDto {
  const redacted = access === 'redacted';
  return {
    id: m.id,
    campaignId: m.campaignId,
    authorId: m.authorId,
    authorName,
    kind: m.kind,
    text: redacted ? null : m.text,
    roll: redacted ? null : (m.roll ?? null),
    visibility: m.visibility,
    recipients: m.recipients,
    redacted,
    createdAt: m.createdAt.toISOString(),
  };
}
