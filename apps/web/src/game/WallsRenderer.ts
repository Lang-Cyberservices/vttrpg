import { Container, Graphics } from 'pixi.js';
import { wallPresetOf, type LightDto, type WallDto, type WallPreset } from '@vttrpg/shared';
import type { Vec } from '@vttrpg/vision';

const WALL_COLORS: Record<WallPreset, number> = {
  wall: 0xf5f5f4,
  window: 0x7dd3fc,
  curtain: 0xc084fc,
  door: 0xf59e0b,
  secret: 0xec4899,
};
const DOOR_COLORS = { closed: 0xb45309, open: 0x16a34a, locked: 0xdc2626 } as const;

export function wallMid(w: Pick<WallDto, 'x1' | 'y1' | 'x2' | 'y2'>): Vec {
  return { x: (w.x1 + w.x2) / 2, y: (w.y1 + w.y2) / 2 };
}

/** Distância de `p` ao segmento `a`–`b`. */
function segmentDistance(p: Vec, a: Vec, b: Vec): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Paredes, ícones de porta e de luz, e a prévia da ferramenta de parede.
 * Linhas e luzes só aparecem para o mestre; portas, para todos (RN-073).
 */
export class WallsRenderer {
  readonly lines = new Graphics();
  readonly icons = new Container();
  private readonly doors = new Graphics();
  private readonly lamps = new Graphics();
  private readonly preview = new Graphics();
  private walls: readonly WallDto[] = [];
  private lights: readonly LightDto[] = [];
  private doorsShown: readonly WallDto[] = [];
  private isGm = false;
  private grid = 70;

  constructor() {
    this.icons.addChild(this.lamps, this.doors, this.preview);
  }

  set(
    walls: readonly WallDto[],
    lights: readonly LightDto[],
    isGm: boolean,
    grid: number,
    doorVisible: (w: WallDto) => boolean,
    selection: { wallId: number | null; lightId: number | null },
    zoom: number,
  ): void {
    this.walls = walls;
    this.lights = lights;
    this.isGm = isGm;
    this.grid = grid;
    const px = 1 / zoom;

    this.lines.clear();
    if (isGm) {
      for (const w of walls) {
        const preset = wallPresetOf(w);
        const open = w.door !== 'none' && w.doorState === 'open';
        const selected = w.id === selection.wallId;
        this.lines
          .moveTo(w.x1, w.y1)
          .lineTo(w.x2, w.y2)
          .stroke({
            width: (selected ? 6 : 3) * px,
            color: selected ? 0xfacc15 : WALL_COLORS[preset ?? 'wall'],
            alpha: open ? 0.4 : 0.9,
            cap: 'round',
          });
      }
      for (const w of walls) {
        this.lines.circle(w.x1, w.y1, 3 * px).circle(w.x2, w.y2, 3 * px);
      }
      if (walls.length > 0) this.lines.fill({ color: 0xffffff, alpha: 0.8 });
    }

    this.doorsShown = walls.filter((w) => w.door !== 'none' && doorVisible(w));
    const r = this.doorRadius();
    this.doors.clear();
    for (const w of this.doorsShown) {
      const m = wallMid(w);
      this.doors
        .roundRect(m.x - r, m.y - r, r * 2, r * 2, r * 0.35)
        .fill({ color: DOOR_COLORS[w.doorState], alpha: 0.9 })
        .stroke({ width: 2 * px, color: w.door === 'secret' ? 0xec4899 : 0xffffff });
      if (w.doorState === 'locked') {
        this.doors.circle(m.x, m.y, r * 0.3).fill(0xffffff);
      } else if (w.doorState === 'open') {
        this.doors.rect(m.x - r * 0.15, m.y - r * 0.6, r * 0.3, r * 1.2).fill(0xffffff);
      } else {
        this.doors.rect(m.x - r * 0.6, m.y - r * 0.15, r * 1.2, r * 0.3).fill(0xffffff);
      }
    }

    this.lamps.clear();
    if (isGm) {
      const lr = this.lightRadius();
      for (const l of lights) {
        const selected = l.id === selection.lightId;
        this.lamps
          .circle(l.x, l.y, lr)
          .fill({ color: l.enabled ? l.color : 0x52525b, alpha: 0.95 })
          .stroke({ width: (selected ? 4 : 2) * px, color: selected ? 0xfacc15 : 0x000000 });
      }
    }
  }

  /** Prévia da polilinha em construção (e do próximo segmento até o cursor). */
  drawPreview(points: readonly Vec[], cursor: Vec | null, zoom: number): void {
    const px = 1 / zoom;
    this.preview.clear();
    if (points.length === 0 && !cursor) return;
    const all = cursor ? [...points, cursor] : points;
    if (all.length >= 2) {
      this.preview.moveTo(all[0]!.x, all[0]!.y);
      for (const p of all.slice(1)) this.preview.lineTo(p.x, p.y);
      this.preview.stroke({ width: 3 * px, color: 0xfacc15, alpha: 0.9 });
    }
    for (const p of all) this.preview.circle(p.x, p.y, 4 * px);
    this.preview.fill(0xfacc15);
  }

  hitDoor(p: Vec): WallDto | null {
    const r = this.doorRadius() * 1.2;
    for (const w of this.doorsShown) {
      const m = wallMid(w);
      if (Math.abs(p.x - m.x) <= r && Math.abs(p.y - m.y) <= r) return w;
    }
    return null;
  }

  hitWall(p: Vec, zoom: number): WallDto | null {
    if (!this.isGm) return null;
    const tol = 6 / zoom;
    let best: WallDto | null = null;
    let bestD = tol;
    for (const w of this.walls) {
      const d = segmentDistance(p, { x: w.x1, y: w.y1 }, { x: w.x2, y: w.y2 });
      if (d <= bestD) {
        best = w;
        bestD = d;
      }
    }
    return best;
  }

  hitLight(p: Vec): LightDto | null {
    if (!this.isGm) return null;
    const r = this.lightRadius() * 1.3;
    for (let i = this.lights.length - 1; i >= 0; i--) {
      const l = this.lights[i]!;
      if (Math.hypot(p.x - l.x, p.y - l.y) <= r) return l;
    }
    return null;
  }

  /** Ponta de parede mais próxima de `p`, para encaixar a ferramenta. */
  nearestEndpoint(p: Vec, zoom: number): Vec | null {
    const tol = 10 / zoom;
    let best: Vec | null = null;
    let bestD = tol;
    for (const w of this.walls) {
      for (const q of [
        { x: w.x1, y: w.y1 },
        { x: w.x2, y: w.y2 },
      ]) {
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        if (d <= bestD) {
          best = q;
          bestD = d;
        }
      }
    }
    return best;
  }

  private doorRadius(): number {
    return Math.max(8, this.grid * 0.16);
  }

  private lightRadius(): number {
    return Math.max(7, this.grid * 0.13);
  }
}
