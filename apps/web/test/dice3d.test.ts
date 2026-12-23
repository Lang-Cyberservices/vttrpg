import { roll, sequenceRng } from '@vttrpg/dice';
import { describe, expect, it } from 'vitest';
import { relabel, rotate, topFace, type Quat } from '../src/dice3d/faces.js';
import { planRoll } from '../src/dice3d/plan.js';
import { dot, SHAPES, type ShapeId } from '../src/dice3d/shapes.js';
import { simulate } from '../src/dice3d/simulate.js';

const IDS: ShapeId[] = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20'];

/** Quaternion que leva o vetor unitário `from` até +Y. */
function toUp(from: readonly [number, number, number]): Quat {
  const [x, y, z] = from;
  const w = 1 + y;
  if (w < 1e-9) return { x: 1, y: 0, z: 0, w: 0 };
  // eixo = from × (0,1,0) = (-z, 0, x)
  const n = Math.hypot(-z, 0, x, w);
  return { x: -z / n, y: 0, z: x / n, w: w / n };
}

/** Pseudoaleatório determinístico para a simulação não variar entre execuções. */
function lcg(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 2 ** 32;
    return s / 2 ** 32;
  };
}

describe('formas dos dados', () => {
  const faces: Record<ShapeId, number> = { d4: 4, d6: 6, d8: 8, d10: 10, d12: 12, d20: 20 };
  it.each(IDS)('%s tem as faces e os valores certos', (id) => {
    const s = SHAPES[id];
    expect(s.faces).toHaveLength(faces[id]);
    expect(s.sides).toBe(faces[id]);
    expect([...s.values].sort((a, b) => a - b)).toEqual(
      Array.from({ length: s.sides }, (_, i) => i + 1),
    );
    // Normais unitárias e para fora (convexo centrado na origem).
    s.faces.forEach((f, i) => {
      const n = s.normals[i]!;
      expect(Math.hypot(...n)).toBeCloseTo(1, 6);
      for (const v of f) expect(dot(s.vertices[v]!, n)).toBeGreaterThan(0);
    });
  });

  it('faces opostas somam lados + 1 (d6, d8, d10, d12, d20)', () => {
    for (const id of IDS.filter((x) => x !== 'd4')) {
      const s = SHAPES[id];
      s.normals.forEach((n, i) => {
        const j = s.normals.findIndex((m) => dot(m, n) < -0.9999);
        expect(s.values[i]! + s.values[j]!).toBe(s.sides + 1);
      });
    }
  });
});

describe('topFace e relabel', () => {
  it('rotate gira +X para +Y com 90° em Z', () => {
    const q = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };
    const [x, y, z] = rotate(q, [1, 0, 0]);
    expect(x).toBeCloseTo(0, 6);
    expect(y).toBeCloseTo(1, 6);
    expect(z).toBeCloseTo(0, 6);
  });

  it.each(IDS)('%s: virando cada face para cima, topFace acha essa face', (id) => {
    const s = SHAPES[id];
    const dirs = s.valueOnVertex ? s.vertices : s.normals;
    dirs.forEach((d, i) => {
      const top = topFace(s, toUp(d));
      expect(top.index).toBe(i);
      expect(top.alignment).toBeCloseTo(1, 6);
    });
  });

  it.each(IDS)('%s: depois de relabel, a face de cima mostra o valor pedido', (id) => {
    const s = SHAPES[id];
    for (let landed = 0; landed < s.sides; landed++) {
      for (let target = 1; target <= s.sides; target++) {
        const labels = relabel(s.values, landed, target);
        expect(labels[landed]).toBe(target);
        expect([...labels].sort((a, b) => a - b)).toEqual([...s.values].sort((a, b) => a - b));
      }
    }
  });

  it('relabel recusa valor inexistente', () => {
    expect(() => relabel(SHAPES.d6.values, 0, 7)).toThrow(RangeError);
  });
});

describe('planRoll', () => {
  it('um dado por resultado, com a forma certa', () => {
    const r = roll('3d6+1d20+2', { rng: sequenceRng([1, 2, 3, 17]) });
    const plan = planRoll(r);
    expect(plan.truncated).toBe(false);
    expect(plan.dice.map((d) => [d.shape, d.value])).toEqual([
      ['d6', 1],
      ['d6', 2],
      ['d6', 3],
      ['d20', 17],
    ]);
  });

  it('d100 vira dois d10 (dezenas e unidades), com 100 = 00 + 0', () => {
    const r = roll('3d%', { rng: sequenceRng([42, 100, 7]) });
    const shown = planRoll(r).dice.map((d) => d.names[d.value - 1]);
    expect(shown).toEqual(['40', '2', '00', '0', '00', '7']);
  });

  it('descartados e rerrolados ficam esmaecidos', () => {
    const r = roll('4d6kh3', { rng: sequenceRng([6, 5, 3, 1]) });
    expect(planRoll(r).dice.map((d) => d.dim)).toEqual([false, false, false, true]);
    const rr = roll('1d6r1', { rng: sequenceRng([1, 4]) });
    expect(planRoll(rr).dice.map((d) => [d.value, d.dim])).toEqual([
      [1, true],
      [4, false],
    ]);
  });

  it('lados fora do padrão não animam', () => {
    const r = roll('1d3+1d7+1d6', { rng: sequenceRng([2, 5, 4]) });
    expect(planRoll(r).dice.map((d) => d.shape)).toEqual(['d6']);
  });

  it('respeita o limite de dados, sem partir o par do d100', () => {
    const r = roll('40d6', { rng: () => 3 });
    const plan = planRoll(r, 30);
    expect(plan.dice).toHaveLength(30);
    expect(plan.truncated).toBe(true);
    const p = planRoll(roll('1d6+1d%', { rng: sequenceRng([2, 55]) }), 2);
    expect(p.dice.map((d) => d.shape)).toEqual(['d6']);
    expect(p.truncated).toBe(true);
  });
});

describe('simulate', () => {
  it('cada dado para com o valor sorteado na face de cima', () => {
    const specs = IDS.flatMap((shape) =>
      [1, SHAPES[shape].sides].map((value) => ({ shape, value, names: [], dim: false })),
    );
    const sim = simulate(specs, 30, 18, lcg(42));
    expect(sim.steps).toBeGreaterThan(30);
    for (const d of sim.dice) {
      const o = (sim.steps - 1) * 7;
      const f = d.frames;
      const q = { x: f[o + 3]!, y: f[o + 4]!, z: f[o + 5]!, w: f[o + 6]! };
      const top = topFace(SHAPES[d.spec.shape], q);
      expect(d.labels[top.index]).toBe(d.spec.value);
      // Dentro da caixa e no chão.
      expect(Math.abs(f[o]!)).toBeLessThan(15);
      expect(Math.abs(f[o + 2]!)).toBeLessThan(9);
      expect(f[o + 1]!).toBeLessThan(2);
    }
  });
});
