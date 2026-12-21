/**
 * Monta a entrada da regra de visibilidade de `@vttrpg/vision` a partir dos
 * dados da cena. O servidor usa para decidir o que cada um recebe; o cliente,
 * para desenhar a mesma coisa.
 */
import {
  VisionWorld,
  wallsSignature,
  type LightSource,
  type SightInput,
  type SightToken,
  type WallLike,
} from '@vttrpg/vision';
import { unitsToPx, type SceneVision, type TokenLight, type TokenVision } from './geometry.js';
import type { FogState, TokenLayer } from './realtime.js';

export interface SceneGeometry {
  gridSize: number;
  gridDistance: number;
  vision: SceneVision;
  fog: FogState;
}

export interface TokenGeometry {
  id: number;
  x: number;
  y: number;
  /** Em células. */
  width: number;
  height: number;
  floorId: number;
  layer: TokenLayer;
  vision: TokenVision;
  light: TokenLight;
}

export interface LightGeometry {
  x: number;
  y: number;
  bright: number;
  dim: number;
  floorId: number;
  enabled: boolean;
}

export interface WallGeometry extends WallLike {
  floorId: number;
}

export function toSightToken(scene: SceneGeometry, t: TokenGeometry): SightToken {
  return {
    id: t.id,
    x: t.x,
    y: t.y,
    width: t.width * scene.gridSize,
    height: t.height * scene.gridSize,
    floorId: t.floorId,
    vision: {
      enabled: t.vision.enabled,
      range: t.vision.range === null ? null : unitsToPx(scene, t.vision.range),
    },
  };
}

/** Luzes ligadas da cena mais as que os tokens carregam, em pixels. */
export function sightLights(
  scene: SceneGeometry,
  lights: readonly LightGeometry[],
  tokens: readonly TokenGeometry[],
): LightSource[] {
  const out: LightSource[] = [];
  for (const l of lights) {
    if (!l.enabled) continue;
    out.push({
      x: l.x,
      y: l.y,
      bright: unitsToPx(scene, l.bright),
      dim: unitsToPx(scene, l.dim),
      floorId: l.floorId,
    });
  }
  for (const t of tokens) {
    if (!t.light || t.layer === 'gm') continue;
    const c = toSightToken(scene, t);
    out.push({
      x: c.x + c.width / 2,
      y: c.y + c.height / 2,
      bright: unitsToPx(scene, t.light.bright),
      dim: unitsToPx(scene, t.light.dim),
      floorId: t.floorId,
    });
  }
  return out;
}

/** Reaproveita a triangulação de um andar enquanto as paredes dele não mudam. */
export class WorldCache {
  private readonly worlds = new Map<string, VisionWorld>();

  constructor(private readonly max = 64) {}

  world(key: string, floorId: number, walls: readonly WallGeometry[]): VisionWorld {
    const own = walls.filter((w) => w.floorId === floorId);
    const id = `${key}|${floorId}|${wallsSignature(own)}`;
    let w = this.worlds.get(id);
    if (w) {
      // Reinsere para manter a ordem de uso recente.
      this.worlds.delete(id);
    } else {
      w = new VisionWorld(own);
      if (this.worlds.size >= this.max) this.worlds.delete(this.worlds.keys().next().value!);
    }
    this.worlds.set(id, w);
    return w;
  }
}

export function buildSight(
  scene: SceneGeometry & { id: number },
  walls: readonly WallGeometry[],
  lights: readonly LightGeometry[],
  tokens: readonly TokenGeometry[],
  cache: WorldCache = new WorldCache(),
): SightInput {
  const perFloor = new Map<number, VisionWorld>();
  return {
    vision: { enabled: scene.vision.enabled, ambient: scene.vision.ambient },
    fog: scene.fog,
    lights: sightLights(scene, lights, tokens),
    world(floorId) {
      let w = perFloor.get(floorId);
      if (!w) {
        w = cache.world(String(scene.id), floorId, walls);
        perFloor.set(floorId, w);
      }
      return w;
    },
  };
}

/** A cena filtra tokens por espectador (visão dinâmica ou névoa manual)? */
export function sceneHidesTokens(scene: Pick<SceneGeometry, 'vision' | 'fog'>): boolean {
  return scene.vision.enabled || scene.fog.enabled;
}
