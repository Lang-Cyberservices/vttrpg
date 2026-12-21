import { fogCovers } from './fog.js';
import type { Ambient, FogLike, LightSource, SightToken, Vec } from './types.js';
import type { VisionWorld } from './world.js';

/**
 * Regra de visibilidade (RN-073), a mesma no servidor (o que cada um recebe)
 * e no cliente (o que se desenha). Tudo em pixels da cena.
 */
export interface SightInput {
  vision: { enabled: boolean; ambient: Ambient };
  fog: FogLike;
  lights: readonly LightSource[];
  /** Mundo de visão de um andar. */
  world(floorId: number): VisionWorld;
}

export function tokenCenter(t: Pick<SightToken, 'x' | 'y' | 'width' | 'height'>): Vec {
  return { x: t.x + t.width / 2, y: t.y + t.height / 2 };
}

/** Centro e quatro cantos recuados: um token meio escondido ainda aparece. */
export function tokenSamples(t: Pick<SightToken, 'x' | 'y' | 'width' | 'height'>): Vec[] {
  const ix = t.width * 0.15;
  const iy = t.height * 0.15;
  return [
    tokenCenter(t),
    { x: t.x + ix, y: t.y + iy },
    { x: t.x + t.width - ix, y: t.y + iy },
    { x: t.x + ix, y: t.y + t.height - iy },
    { x: t.x + t.width - ix, y: t.y + t.height - iy },
  ];
}

export function isLit(input: SightInput, p: Vec, floorId: number): boolean {
  if (input.vision.ambient !== 'dark') return true;
  const world = input.world(floorId);
  for (const l of input.lights) {
    if (l.floorId !== floorId) continue;
    const r = Math.max(l.bright, l.dim);
    if (Math.hypot(p.x - l.x, p.y - l.y) > r) continue;
    if (world.canSee(l, p)) return true;
  }
  return false;
}

/**
 * O ponto `p` do andar é visível para quem tem estas fontes?
 * Com visão desligada na cena, só a névoa manual conta.
 */
export function isPointVisible(
  input: SightInput,
  sources: readonly SightToken[],
  p: Vec,
  floorId: number,
): boolean {
  if (fogCovers(input.fog, p)) return false;
  if (!input.vision.enabled) return true;
  const world = input.world(floorId);
  let lit: boolean | undefined;
  for (const s of sources) {
    if (s.floorId !== floorId || !s.vision.enabled) continue;
    const c = tokenCenter(s);
    if (!world.canSee(c, p)) continue;
    if (s.vision.range !== null && Math.hypot(p.x - c.x, p.y - c.y) <= s.vision.range) return true;
    lit ??= isLit(input, p, floorId);
    if (lit) return true;
  }
  return false;
}

/**
 * Tokens que o espectador vê: os próprios (`own`) sempre, os demais se algum
 * ponto de amostra for visível pelas fontes dele.
 */
export function visibleTokenIds(
  input: SightInput,
  tokens: readonly SightToken[],
  sources: readonly SightToken[],
  own: ReadonlySet<number>,
): Set<number> {
  const out = new Set<number>();
  for (const t of tokens) {
    if (
      own.has(t.id) ||
      tokenSamples(t).some((p) => isPointVisible(input, sources, p, t.floorId))
    ) {
      out.add(t.id);
    }
  }
  return out;
}

/**
 * Pode interagir com a porta? Basta uma fonte no mesmo andar enxergar o meio
 * dela (sem exigir luz: dá para tatear uma porta no escuro).
 */
export function canReachDoor(
  input: SightInput,
  sources: readonly SightToken[],
  door: { x1: number; y1: number; x2: number; y2: number },
  floorId: number,
): boolean {
  if (!input.vision.enabled) return true;
  const mid = { x: (door.x1 + door.x2) / 2, y: (door.y1 + door.y2) / 2 };
  const world = input.world(floorId);
  return sources.some(
    (s) => s.floorId === floorId && s.vision.enabled && world.canSee(tokenCenter(s), mid),
  );
}
