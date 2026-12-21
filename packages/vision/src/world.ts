import { CDT } from './pa/cdt.js';
import type { Point } from './pa/tds.js';
import { computeVisibility } from './pa/te.js';
import { pointInPolygon } from './geometry.js';
import type { Vec, WallLike } from './types.js';
import { blocksSight } from './walls.js';

const MAX_CACHE = 4096;
/** Distância (px) com que um ponto na borda é puxado para dentro antes do teste. */
const NUDGE = 0.5;

const round = (n: number) => parseFloat(n.toFixed(6));

/**
 * Triangulação de visão de um andar: as paredes que bloqueiam visão entram
 * como restrições do CDT e cada consulta caminha pela triangulação (expansão
 * triangular). Monta o CDT só na primeira consulta e guarda os polígonos.
 */
export class VisionWorld {
  private cdt: CDT | null = null;
  private readonly segments: [Point, Point][];
  private readonly cache = new Map<string, Vec[]>();

  constructor(walls: readonly WallLike[]) {
    this.segments = [];
    for (const w of walls) {
      if (!blocksSight(w)) continue;
      const a: Point = [round(w.x1), round(w.y1)];
      const b: Point = [round(w.x2), round(w.y2)];
      if (a[0] === b[0] && a[1] === b[1]) continue;
      this.segments.push([a, b]);
    }
  }

  get wallCount(): number {
    return this.segments.length;
  }

  private triangulation(): CDT {
    if (this.cdt) return this.cdt;
    const cdt = new CDT();
    for (const [a, b] of this.segments) cdt.insertConstraint(a, b);
    addOuterWalls(cdt);
    this.cdt = cdt;
    return cdt;
  }

  /** Polígono do que se vê de `origin` (sem limite de alcance). */
  visibility(origin: Vec): Vec[] {
    const key = `${round(origin.x)},${round(origin.y)}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const raw = computeVisibility([round(origin.x), round(origin.y)], this.triangulation());
    const poly = raw.map(([x, y]) => ({ x, y }));
    if (this.cache.size >= MAX_CACHE) this.cache.clear();
    this.cache.set(key, poly);
    return poly;
  }

  /** `to` é visível de `from`? Um ponto na própria parede conta como visível do lado de `from`. */
  canSee(from: Vec, to: Vec): boolean {
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    const d = Math.hypot(dx, dy);
    if (d < NUDGE) return true;
    const p = { x: to.x + (dx / d) * NUDGE, y: to.y + (dy / d) * NUDGE };
    return pointInPolygon(p, this.visibility(from));
  }
}

/** Caixa externa enorme, como o `addWalls` do PlanarAlly: a expansão sempre para numa restrição. */
function addOuterWalls(cdt: CDT): void {
  const n = 1e8;
  const f = 1e11;
  cdt.insertConstraint([-n, -n], [-n, n]);
  cdt.insertConstraint([-n, n], [-f, n]);
  cdt.insertConstraint([-f, n], [-f, -n]);
  cdt.insertConstraint([-f, -n], [-n, -n]);
  cdt.insertConstraint([-n, -n], [n, -n]);
  cdt.insertConstraint([n, -n], [n, -f]);
  cdt.insertConstraint([n, -f], [-n, -f]);
  cdt.insertConstraint([-n, -f], [-n, -n]);
  cdt.insertConstraint([n, -n], [n, n]);
  cdt.insertConstraint([n, n], [f, n]);
  cdt.insertConstraint([f, n], [f, -n]);
  cdt.insertConstraint([f, -n], [n, -n]);
  cdt.insertConstraint([-n, n], [n, n]);
  cdt.insertConstraint([n, n], [n, f]);
  cdt.insertConstraint([n, f], [-n, f]);
  cdt.insertConstraint([-n, f], [-n, n]);
}
