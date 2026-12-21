import type { Vec } from './types.js';

const EPS = 1e-9;

export function distance(a: Vec, b: Vec): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Par ou ímpar (ray casting). Pontos exatamente na borda podem cair de qualquer lado. */
export function pointInPolygon(p: Vec, poly: readonly Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** Área com sinal: positiva quando os vértices giram no sentido de x para y. */
export function signedArea(poly: readonly Vec[]): number {
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    s += poly[j]!.x * poly[i]!.y - poly[i]!.x * poly[j]!.y;
  }
  return s / 2;
}

/**
 * Parâmetro t ∈ [0, 1] ao longo de a→b onde o segmento cruza c→d, ou null.
 * Segmentos colineares não contam como cruzamento.
 */
export function segmentHit(a: Vec, b: Vec, c: Vec, d: Vec): number | null {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < EPS) return null;
  const qx = c.x - a.x;
  const qy = c.y - a.y;
  const t = (qx * sy - qy * sx) / denom;
  const u = (qx * ry - qy * rx) / denom;
  if (t < -EPS || t > 1 + EPS || u < -EPS || u > 1 + EPS) return null;
  return Math.min(1, Math.max(0, t));
}

/** Interseções do segmento a→b com o círculo (centro o, raio r), em t crescente. */
function circleHits(a: Vec, b: Vec, o: Vec, r: number): number[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const fx = a.x - o.x;
  const fy = a.y - o.y;
  const A = dx * dx + dy * dy;
  if (A < EPS) return [];
  const B = 2 * (fx * dx + fy * dy);
  const C = fx * fx + fy * fy - r * r;
  const disc = B * B - 4 * A * C;
  if (disc <= 0) return [];
  const sq = Math.sqrt(disc);
  return [(-B - sq) / (2 * A), (-B + sq) / (2 * A)].filter((t) => t > EPS && t < 1 - EPS);
}

/**
 * Interseção de um polígono estrelado em relação a `o` (como um polígono de
 * visibilidade) com o disco de centro `o` e raio `r`. Os trechos fora do disco
 * viram arcos. `step` é o ângulo máximo entre pontos do arco.
 */
export function clipToCircle(o: Vec, poly: readonly Vec[], r: number, step = Math.PI / 24): Vec[] {
  if (poly.length < 3 || r <= 0) return [];
  const dir = signedArea(poly) >= 0 ? 1 : -1;
  const inside = (p: Vec) => distance(o, p) <= r;
  const out: Vec[] = [];
  let exit: Vec | null = null;
  let pendingEntry: Vec | null = null;

  const arc = (from: Vec, to: Vec) => {
    const a0 = Math.atan2(from.y - o.y, from.x - o.x);
    const a1 = Math.atan2(to.y - o.y, to.x - o.x);
    let delta = (a1 - a0) * dir;
    while (delta < 0) delta += Math.PI * 2;
    while (delta >= Math.PI * 2) delta -= Math.PI * 2;
    const n = Math.ceil(delta / step);
    for (let k = 1; k < n; k++) {
      const ang = a0 + ((delta * k) / n) * dir;
      out.push({ x: o.x + Math.cos(ang) * r, y: o.y + Math.sin(ang) * r });
    }
  };
  const enter = (p: Vec) => {
    if (exit) arc(exit, p);
    else pendingEntry = p;
    exit = null;
    out.push(p);
  };
  const leave = (p: Vec) => {
    out.push(p);
    exit = p;
  };

  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const aIn = inside(a);
    if (aIn) out.push(a);
    let state = aIn;
    for (const t of circleHits(a, b, o, r)) {
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      if (state) leave(p);
      else enter(p);
      state = !state;
    }
  }

  // Nenhuma borda dentro do disco: o disco inteiro está no polígono.
  if (out.length === 0) {
    const full: Vec[] = [];
    const n = Math.ceil((Math.PI * 2) / step);
    for (let k = 0; k < n; k++) {
      const ang = (Math.PI * 2 * k) / n;
      full.push({ x: o.x + Math.cos(ang) * r, y: o.y + Math.sin(ang) * r });
    }
    return full;
  }
  // Fecha o arco que dá a volta pelo início da lista.
  if (exit && pendingEntry) arc(exit, pendingEntry);
  return out;
}
