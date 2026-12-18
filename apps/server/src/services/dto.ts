import type {
  ChatMessageDto,
  MessageAccess,
  SceneDto,
  SceneSummaryDto,
  TokenDto,
} from '@vttrpg/shared';
import type { chatMessages, scenes, tokens } from '../db/schema.js';
import { assetUrl } from '../http/asset-routes.js';

export type SceneRow = typeof scenes.$inferSelect;
export type TokenRow = typeof tokens.$inferSelect;
export type MessageRow = typeof chatMessages.$inferSelect;

export const toSceneSummary = (s: SceneRow): SceneSummaryDto => ({
  id: s.id,
  name: s.name,
  sort: s.sort,
});

export const toSceneDto = (s: SceneRow): SceneDto => ({
  ...toSceneSummary(s),
  campaignId: s.campaignId,
  mapAssetId: s.mapAssetId,
  mapUrl: s.mapAssetId ? assetUrl(s.mapAssetId) : null,
  width: s.width,
  height: s.height,
  gridSize: s.gridSize,
  gridType: s.gridType,
  gridColor: s.gridColor,
  gridDistance: s.gridDistance,
  gridUnits: s.gridUnits,
  backgroundColor: s.backgroundColor,
  fog: s.fog,
  version: s.version,
});

export const toTokenDto = (t: TokenRow): TokenDto => ({
  id: t.id,
  sceneId: t.sceneId,
  name: t.name,
  imageAssetId: t.imageAssetId,
  imageUrl: t.imageAssetId ? assetUrl(t.imageAssetId) : null,
  x: t.x,
  y: t.y,
  width: t.width,
  height: t.height,
  layer: t.layer,
  color: t.color,
  controlledBy: t.controlledBy,
  version: t.version,
});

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
