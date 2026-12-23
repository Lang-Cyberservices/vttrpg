import {
  Body,
  ContactMaterial,
  ConvexPolyhedron,
  Material,
  Plane,
  Quaternion,
  Vec3 as CVec3,
  World,
} from 'cannon-es';
import { relabel, topFace } from './faces.js';
import type { DieSpec } from './plan.js';
import { SHAPES, type ShapeId } from './shapes.js';

/** Tamanho de cada forma (raio circunscrito, em unidades do mundo). */
export const DIE_SIZE: Record<ShapeId, number> = {
  d4: 1.05,
  d6: 0.9,
  d8: 0.95,
  d10: 0.95,
  d12: 1,
  d20: 1.05,
};

export const STEP = 1 / 60;
const MAX_STEPS = 6 * 60;
const MAX_ATTEMPTS = 4;
/** Abaixo disso o dado ficou "encavalado" (apoiado noutro dado ou na parede). */
const MIN_ALIGNMENT = 0.9;

export interface SimulatedDie {
  spec: DieSpec;
  /** Valor de cada face (ou vértice, no d4) já com o resultado para cima. */
  labels: number[];
  /** Por passo: x, y, z, qx, qy, qz, qw. */
  frames: Float32Array;
}

export interface Simulation {
  dice: SimulatedDie[];
  steps: number;
}

/** Uma forma por corpo: o cannon-es guarda no Shape a referência ao corpo. */
function physicsShape(id: ShapeId): ConvexPolyhedron {
  const shape = SHAPES[id];
  const size = DIE_SIZE[id];
  return new ConvexPolyhedron({
    vertices: shape.vertices.map((v) => new CVec3(v[0] * size, v[1] * size, v[2] * size)),
    faces: shape.faces,
  });
}

/**
 * Joga os dados numa caixa `width` × `depth` (em unidades do mundo, centrada
 * na origem, chão em y = 0) e grava a trajetória. Depois de parados, troca os
 * números para o valor sorteado ficar na face de cima.
 */
export function simulate(
  specs: DieSpec[],
  width: number,
  depth: number,
  random = Math.random,
): Simulation {
  let best: Simulation | null = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const { sim, ok } = attemptThrow(specs, width, depth, random);
    best = sim;
    if (ok) break;
  }
  return best!;
}

function attemptThrow(
  specs: DieSpec[],
  width: number,
  depth: number,
  random: () => number,
): { sim: Simulation; ok: boolean } {
  const world = new World({ gravity: new CVec3(0, -45, 0) });
  world.allowSleep = true;
  const diceMat = new Material('dice');
  const floorMat = new Material('floor');
  const wallMat = new Material('wall');
  world.addContactMaterial(
    new ContactMaterial(diceMat, floorMat, { friction: 0.35, restitution: 0.3 }),
  );
  world.addContactMaterial(
    new ContactMaterial(diceMat, wallMat, { friction: 0.1, restitution: 0.6 }),
  );
  world.addContactMaterial(
    new ContactMaterial(diceMat, diceMat, { friction: 0.2, restitution: 0.4 }),
  );

  const addPlane = (normal: CVec3, position: CVec3, material: Material): void => {
    const body = new Body({ mass: 0, material, shape: new Plane() });
    body.quaternion.setFromVectors(new CVec3(0, 0, 1), normal);
    body.position.copy(position);
    world.addBody(body);
  };
  const hw = width / 2;
  const hd = depth / 2;
  addPlane(new CVec3(0, 1, 0), new CVec3(0, 0, 0), floorMat);
  addPlane(new CVec3(1, 0, 0), new CVec3(-hw, 0, 0), wallMat);
  addPlane(new CVec3(-1, 0, 0), new CVec3(hw, 0, 0), wallMat);
  addPlane(new CVec3(0, 0, 1), new CVec3(0, 0, -hd), wallMat);
  addPlane(new CVec3(0, 0, -1), new CVec3(0, 0, hd), wallMat);

  // Todos saem do mesmo lado, espalhados, rumo ao centro.
  const side = Math.floor(random() * 4);
  const bodies = specs.map((spec, i) => {
    const body = new Body({
      mass: spec.shape === 'd4' ? 0.8 : 1,
      material: diceMat,
      shape: physicsShape(spec.shape),
      allowSleep: true,
      sleepSpeedLimit: 0.4,
      sleepTimeLimit: 0.2,
      linearDamping: 0.2,
      angularDamping: 0.25,
    });
    const spread = (random() - 0.5) * 0.7 + ((i % 5) - 2) * 0.12;
    const row = 1.6 + Math.floor(i / 5) * 1.6;
    const along = (s: number, half: number): number => s * half;
    const depthOf = side < 2 ? hd : hw;
    const inset = Math.min(row, Math.max(1, depthOf - 1));
    let x: number;
    let z: number;
    switch (side) {
      case 0:
        [x, z] = [along(spread, hw), hd - inset];
        break;
      case 1:
        [x, z] = [along(spread, hw), -hd + inset];
        break;
      case 2:
        [x, z] = [hw - inset, along(spread, hd)];
        break;
      default:
        [x, z] = [-hw + inset, along(spread, hd)];
    }
    body.position.set(x, 2 + random() * 2, z);
    const q = new Quaternion();
    q.setFromEuler(random() * Math.PI * 2, random() * Math.PI * 2, random() * Math.PI * 2);
    body.quaternion.copy(q);
    const speed = 11 + random() * 7;
    const tx = (random() - 0.5) * hw * 0.6;
    const tz = (random() - 0.5) * hd * 0.6;
    const dir = new CVec3(tx - x, 0, tz - z);
    dir.normalize();
    body.velocity.set(dir.x * speed, 4 + random() * 4, dir.z * speed);
    body.angularVelocity.set((random() - 0.5) * 30, (random() - 0.5) * 30, (random() - 0.5) * 30);
    world.addBody(body);
    return body;
  });

  const frames = specs.map(() => new Float32Array(MAX_STEPS * 7));
  let steps = 0;
  while (steps < MAX_STEPS) {
    world.step(STEP);
    bodies.forEach((b, i) => {
      const f = frames[i]!;
      const o = steps * 7;
      f[o] = b.position.x;
      f[o + 1] = b.position.y;
      f[o + 2] = b.position.z;
      f[o + 3] = b.quaternion.x;
      f[o + 4] = b.quaternion.y;
      f[o + 5] = b.quaternion.z;
      f[o + 6] = b.quaternion.w;
    });
    steps++;
    if (bodies.every((b) => b.sleepState === Body.SLEEPING)) break;
  }

  let ok = true;
  const dice = specs.map((spec, i) => {
    const shape = SHAPES[spec.shape];
    const top = topFace(shape, bodies[i]!.quaternion);
    if (top.alignment < MIN_ALIGNMENT) ok = false;
    return {
      spec,
      labels: relabel(shape.values, top.index, spec.value),
      frames: frames[i]!.subarray(0, steps * 7),
    };
  });
  return { sim: { dice, steps }, ok };
}
