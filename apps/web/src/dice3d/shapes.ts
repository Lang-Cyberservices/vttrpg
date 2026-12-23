/**
 * Geometria dos dados (sem three.js nem física, para poder testar no node).
 *
 * Cada forma é um poliedro convexo centrado na origem, com raio circunscrito 1.
 * As faces vêm em sentido anti-horário visto de fora (o que o cannon-es exige)
 * e cada uma tem um valor padrão. No d4 o resultado é o vértice de cima, então
 * os valores ficam nos vértices.
 */

export type Vec3 = readonly [number, number, number];
export type ShapeId = 'd4' | 'd6' | 'd8' | 'd10' | 'd12' | 'd20';

export interface DieShape {
  id: ShapeId;
  /** Quantidade de valores (4, 6, 8, 10, 12 ou 20). */
  sides: number;
  vertices: Vec3[];
  /** Índices dos vértices de cada face, anti-horário visto de fora. */
  faces: number[][];
  /** Normal externa unitária de cada face. */
  normals: Vec3[];
  /**
   * Valor (1..sides) de cada face; no d4, de cada vértice. A ordem segue
   * `faces` (ou `vertices`, no d4).
   */
  values: number[];
  /** true quando o valor fica nos vértices (d4) em vez das faces. */
  valueOnVertex: boolean;
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const normalize = (a: Vec3): Vec3 => scale(a, 1 / length(a));

/** Centro (média dos vértices) de uma face. */
export function faceCenter(vertices: Vec3[], face: number[]): Vec3 {
  let c: Vec3 = [0, 0, 0];
  for (const i of face) c = add(c, vertices[i]!);
  return scale(c, 1 / face.length);
}

/** Normal pelo método de Newell (vale para polígonos com 3+ vértices). */
function newellNormal(vertices: Vec3[], face: number[]): Vec3 {
  let n: Vec3 = [0, 0, 0];
  for (let k = 0; k < face.length; k++) {
    const a = vertices[face[k]!]!;
    const b = vertices[face[(k + 1) % face.length]!]!;
    n = add(n, [
      (a[1] - b[1]) * (a[2] + b[2]),
      (a[2] - b[2]) * (a[0] + b[0]),
      (a[0] - b[0]) * (a[1] + b[1]),
    ]);
  }
  return normalize(n);
}

/** Ordena os vértices de uma face no sentido anti-horário em torno de `out`. */
function sortAround(vertices: Vec3[], face: number[], out: Vec3): number[] {
  const c = faceCenter(vertices, face);
  const ref = normalize(sub(vertices[face[0]!]!, c));
  const side = cross(out, ref);
  const angle = (i: number): number => {
    const d = sub(vertices[i]!, c);
    return Math.atan2(dot(d, side), dot(d, ref));
  };
  return [...face].sort((a, b) => angle(a) - angle(b));
}

/**
 * Para sólidos regulares: a face cuja normal é `n` reúne os vértices mais
 * distantes nessa direção.
 */
function facesFromNormals(vertices: Vec3[], normals: Vec3[]): number[][] {
  return normals.map((raw) => {
    const n = normalize(raw);
    const best = Math.max(...vertices.map((v) => dot(v, n)));
    const face = vertices.flatMap((v, i) => (Math.abs(dot(v, n) - best) < 1e-4 ? [i] : []));
    return sortAround(vertices, face, n);
  });
}

function toUnitRadius(vertices: Vec3[]): Vec3[] {
  const r = Math.max(...vertices.map(length));
  return vertices.map((v) => scale(v, 1 / r));
}

/** Valores com faces opostas somando sides+1, como nos dados de verdade. */
function oppositeValues(normals: Vec3[]): number[] {
  const values = new Array<number>(normals.length).fill(0);
  let next = 1;
  for (let i = 0; i < normals.length; i++) {
    if (values[i]) continue;
    const j = normals.findIndex((n, k) => k !== i && !values[k] && dot(n, normals[i]!) < -1 + 1e-4);
    values[i] = next;
    if (j >= 0) values[j] = normals.length + 1 - next;
    next++;
  }
  return values;
}

function build(
  id: ShapeId,
  rawVertices: Vec3[],
  faces: number[][],
  valueOnVertex = false,
): DieShape {
  const vertices = toUnitRadius(rawVertices);
  // Garante o sentido anti-horário visto de fora.
  const oriented = faces.map((f) => {
    const out = normalize(faceCenter(vertices, f));
    return sortAround(vertices, f, out);
  });
  const normals = oriented.map((f) => newellNormal(vertices, f));
  const sides = valueOnVertex ? vertices.length : oriented.length;
  const values = valueOnVertex ? vertices.map((_, i) => i + 1) : oppositeValues(normals);
  return { id, sides, vertices, faces: oriented, normals, values, valueOnVertex };
}

const PHI = (1 + Math.sqrt(5)) / 2;

function d4(): DieShape {
  const v: Vec3[] = [
    [1, 1, 1],
    [1, -1, -1],
    [-1, 1, -1],
    [-1, -1, 1],
  ];
  // A face oposta a cada vértice tem normal -vértice.
  return build(
    'd4',
    v,
    facesFromNormals(
      v,
      v.map((x) => scale(x, -1)),
    ),
    true,
  );
}

function d6(): DieShape {
  const v = CUBE;
  const n: Vec3[] = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];
  return build('d6', v, facesFromNormals(v, n));
}

function d8(): DieShape {
  const v: Vec3[] = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];
  return build('d8', v, facesFromNormals(v, CUBE));
}

/** Permutações cíclicas de (0, ±a, ±b). */
function cyclic(a: number, b: number): Vec3[] {
  const v: Vec3[] = [];
  for (const x of [-a, a]) {
    for (const y of [-b, b]) {
      v.push([0, x, y], [x, y, 0], [y, 0, x]);
    }
  }
  return v;
}

const CUBE: Vec3[] = [];
for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) CUBE.push([x, y, z]);

/**
 * Icosaedro (0, ±1, ±φ) e seu dual, o dodecaedro (±1, ±1, ±1) + (0, ±φ, ±1/φ):
 * os vértices de um apontam para o centro das faces do outro.
 */
function d12(): DieShape {
  const v = [...CUBE, ...cyclic(PHI, 1 / PHI)];
  return build('d12', v, facesFromNormals(v, cyclic(1, PHI)));
}

function d20(): DieShape {
  const v = cyclic(1, PHI);
  return build('d20', v, facesFromNormals(v, [...CUBE, ...cyclic(PHI, 1 / PHI)]));
}

/**
 * d10: trapezoedro pentagonal. Para as pipas serem planas, a altura das pontas
 * (h) e a dos anéis (z) obedecem h = z·(1+cos36°)/(1−cos36°).
 */
function d10(): DieShape {
  const h = 1;
  const c = Math.cos(Math.PI / 5);
  const z = (h * (1 - c)) / (1 + c);
  const r = 0.95;
  const v: Vec3[] = [
    [0, h, 0],
    [0, -h, 0],
  ];
  for (let k = 0; k < 5; k++) {
    const a = (2 * Math.PI * k) / 5;
    v.push([r * Math.cos(a), z, r * Math.sin(a)]);
  }
  for (let k = 0; k < 5; k++) {
    const a = (2 * Math.PI * k) / 5 + Math.PI / 5;
    v.push([r * Math.cos(a), -z, r * Math.sin(a)]);
  }
  const up = (k: number): number => 2 + (k % 5);
  const low = (k: number): number => 7 + (((k % 5) + 5) % 5);
  const faces: number[][] = [];
  for (let k = 0; k < 5; k++) faces.push([0, up(k), low(k), up(k + 1)]);
  for (let k = 0; k < 5; k++) faces.push([1, low(k - 1), up(k), low(k)]);
  return build('d10', v, faces);
}

export const SHAPES: Record<ShapeId, DieShape> = {
  d4: d4(),
  d6: d6(),
  d8: d8(),
  d10: d10(),
  d12: d12(),
  d20: d20(),
};
