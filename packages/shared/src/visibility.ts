/**
 * Regras puras de visibilidade (RN-005, RN-055, RN-006). O servidor usa estas
 * funções para decidir o que cada espectador recebe; elas não dependem de banco.
 */
import type { CampaignRole, OwnershipLevel } from './roles.js';
import type { MessageVisibility, TokenLayer } from './realtime.js';
import type { TokenDisplay } from './geometry.js';

export interface Viewer {
  userId: number;
  role: CampaignRole;
}

export type MessageAccess = 'full' | 'redacted' | 'none';

export function messageAccess(
  msg: { authorId: number; visibility: MessageVisibility; recipients: number[] },
  viewer: Viewer,
): MessageAccess {
  const isGm = viewer.role === 'gm';
  const isAuthor = msg.authorId === viewer.userId;
  switch (msg.visibility) {
    case 'public':
      return 'full';
    case 'gm':
      return isGm || isAuthor ? 'full' : 'none';
    case 'blind':
      if (isGm) return 'full';
      return isAuthor ? 'redacted' : 'none';
    case 'whisper':
      return isAuthor || msg.recipients.includes(viewer.userId) ? 'full' : 'none';
  }
}

/** Tokens na camada do mestre nunca saem do servidor para jogadores. */
export function canSeeToken(token: { layer: TokenLayer }, viewer: Viewer): boolean {
  return viewer.role === 'gm' || token.layer !== 'gm';
}

/** Jogadores só enxergam a cena ativa; mestres enxergam todas. */
export function canSeeScene(
  sceneId: number,
  activeSceneId: number | null,
  viewer: Viewer,
): boolean {
  return viewer.role === 'gm' || sceneId === activeSceneId;
}

/**
 * Pode mover/alterar o token? Mestre: sempre. Jogador: só tokens que controla
 * (listado em controlledBy ou dono do ator), fora da camada do mestre e apenas
 * os campos de movimento (RN-076).
 */
export function canEditToken(
  token: { layer: TokenLayer; controlledBy: number[] },
  viewer: Viewer,
  fields: readonly string[],
  actorLevel: OwnershipLevel = 'none',
): boolean {
  if (viewer.role === 'gm') return true;
  if (viewer.role !== 'player') return false;
  if (token.layer === 'gm') return false;
  if (!token.controlledBy.includes(viewer.userId) && actorLevel !== 'owner') return false;
  return fields.every((f) => f === 'x' || f === 'y');
}

/** Controla o token: está em `controlledBy` ou é dono do ator. */
export function controlsToken(
  token: { controlledBy: number[] },
  viewer: Viewer,
  actorLevel: OwnershipLevel = 'none',
): boolean {
  return token.controlledBy.includes(viewer.userId) || actorLevel === 'owner';
}

/**
 * O token serve de fonte de visão para este jogador? Precisa controlá-lo,
 * ter visão ligada e estar fora da camada do mestre (RN-073).
 */
export function isVisionSource(
  token: { layer: TokenLayer; controlledBy: number[]; vision: { enabled: boolean } },
  viewer: Viewer,
  actorLevel: OwnershipLevel = 'none',
): boolean {
  return token.layer !== 'gm' && token.vision.enabled && controlsToken(token, viewer, actorLevel);
}

/** O espectador vê o nome ou as barras do token com esta configuração (RN-075)? */
export function tokenDisplayVisible(
  mode: TokenDisplay,
  token: { controlledBy: number[] },
  viewer: Viewer,
  actorLevel: OwnershipLevel = 'none',
): boolean {
  if (viewer.role === 'gm') return true;
  switch (mode) {
    case 'always':
    case 'hover':
      return true;
    case 'owner':
      return controlsToken(token, viewer, actorLevel);
    case 'gm':
      return false;
  }
}
