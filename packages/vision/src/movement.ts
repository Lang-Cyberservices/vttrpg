import { segmentHit } from './geometry.js';
import type { Vec, WallLike } from './types.js';
import { blocksMovement } from './walls.js';

/** Abaixo disso o cruzamento é considerado no ponto de partida (o token já estava encostado). */
const START_EPS = 1e-6;

/**
 * Primeiro ponto em que o caminho reto `from → to` bate numa parede que
 * bloqueia movimento, ou null se o caminho está livre (RN-076).
 */
export function firstBlockingHit(from: Vec, to: Vec, walls: readonly WallLike[]): Vec | null {
  let best: number | null = null;
  for (const w of walls) {
    if (!blocksMovement(w)) continue;
    const t = segmentHit(from, to, { x: w.x1, y: w.y1 }, { x: w.x2, y: w.y2 });
    if (t === null || t <= START_EPS) continue;
    if (best === null || t < best) best = t;
  }
  if (best === null) return null;
  return { x: from.x + (to.x - from.x) * best, y: from.y + (to.y - from.y) * best };
}
