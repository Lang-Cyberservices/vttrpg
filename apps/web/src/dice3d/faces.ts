import { cross, type DieShape, type Vec3 } from './shapes.js';

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

/** Gira `v` pelo quaternion unitário `q`. */
export function rotate(q: Quat, v: Vec3): Vec3 {
  const u: Vec3 = [q.x, q.y, q.z];
  const c = cross(u, v);
  const t: Vec3 = [2 * c[0], 2 * c[1], 2 * c[2]];
  const ut = cross(u, t);
  return [v[0] + q.w * t[0] + ut[0], v[1] + q.w * t[1] + ut[1], v[2] + q.w * t[2] + ut[2]];
}

export interface TopFace {
  /** Índice da face (ou do vértice, no d4) virada para cima. */
  index: number;
  /** Quão alinhada com o "para cima" ela está: 1 = perfeitamente deitada. */
  alignment: number;
}

/** Face (ou vértice, no d4) mais virada para +Y depois da rotação `q`. */
export function topFace(shape: DieShape, q: Quat): TopFace {
  const dirs = shape.valueOnVertex ? shape.vertices : shape.normals;
  let index = 0;
  let alignment = -Infinity;
  dirs.forEach((d, i) => {
    const y = rotate(q, d)[1];
    if (y > alignment) {
      alignment = y;
      index = i;
    }
  });
  return { index, alignment };
}

/**
 * Troca os números entre a face que ficou para cima e a que tem o valor
 * sorteado, para o resultado do servidor aparecer sem mexer na física.
 */
export function relabel(labels: readonly number[], landed: number, target: number): number[] {
  const out = [...labels];
  const j = out.indexOf(target);
  if (j < 0) throw new RangeError(`Valor ${target} não existe neste dado`);
  [out[landed], out[j]] = [out[j]!, out[landed]!];
  return out;
}
