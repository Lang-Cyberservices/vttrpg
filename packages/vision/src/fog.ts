import type { FogLike, Vec } from './types.js';

/** Névoa manual (M1): começa tudo coberto e as operações se aplicam em ordem. */
export function fogCovers(fog: FogLike, p: Vec): boolean {
  if (!fog.enabled) return false;
  let covered = true;
  for (const op of fog.ops) {
    if (p.x >= op.x && p.x <= op.x + op.w && p.y >= op.y && p.y <= op.y + op.h) {
      covered = op.t === 'hide';
    }
  }
  return covered;
}
