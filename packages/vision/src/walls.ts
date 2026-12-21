import type { WallLike } from './types.js';

/** Porta aberta não bloqueia nada; fechada ou trancada segue as flags da parede. */
export function isOpenDoor(w: Pick<WallLike, 'door' | 'doorState'>): boolean {
  return w.door !== 'none' && w.doorState === 'open';
}

export function blocksSight(w: WallLike): boolean {
  return w.sight && !isOpenDoor(w);
}

export function blocksMovement(w: WallLike): boolean {
  return w.move && !isOpenDoor(w);
}

/** Muda quando muda algo que altera a triangulação de visão. */
export function wallsSignature(walls: readonly WallLike[]): string {
  return walls
    .filter(blocksSight)
    .map((w) => `${w.x1},${w.y1},${w.x2},${w.y2}`)
    .sort()
    .join(';');
}
