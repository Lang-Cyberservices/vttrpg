import { describe, expect, it } from 'vitest';
import {
  alignTransform,
  cellOf,
  draftFromDrag,
  guessCount,
  resizeCell,
  restoreTransform,
  type AlignResult,
  type SceneFrame,
} from '../src/game/grid-align.js';

/** Posição na cena nova de um ponto da imagem dado em px da cena antiga. */
function mapped(before: SceneFrame, after: AlignResult, x: number, y: number) {
  const sx = (after.width - after.mapOffsetX) / (before.width - before.mapOffsetX);
  const sy = (after.height - after.mapOffsetY) / (before.height - before.mapOffsetY);
  return {
    x: after.mapOffsetX + (x - before.mapOffsetX) * sx,
    y: after.mapOffsetY + (y - before.mapOffsetY) * sy,
  };
}

const offGrid = (v: number, g: number) => Math.abs(v / g - Math.round(v / g)) * g;

describe('draftFromDrag', () => {
  it('normaliza o arraste em qualquer direção e estima as células', () => {
    const a = draftFromDrag({ x: 400, y: 300 }, { x: 50, y: 20 }, 70);
    expect(a).toEqual({ x: 50, y: 20, width: 350, height: 280, cols: 5, rows: 4 });
  });

  it('nunca estima zero células', () => {
    expect(guessCount(10, 70)).toBe(1);
  });
});

describe('resizeCell', () => {
  it('muda a célula mantendo a origem e a contagem', () => {
    const d = resizeCell({ x: 5, y: 6, width: 350, height: 140, cols: 5, rows: 2 }, 0.5);
    expect(d.x).toBe(5);
    expect(cellOf(d)).toEqual({ w: 70.5, h: 70.5 });
  });
});

describe('alignTransform', () => {
  const natural: SceneFrame = { width: 2000, height: 1500, mapOffsetX: 0, mapOffsetY: 0 };

  it('grade já alinhada não muda nada', () => {
    const scene = { width: 2100, height: 1400, mapOffsetX: 0, mapOffsetY: 0 };
    const r = alignTransform(scene, { x: 140, y: 70, width: 350, height: 350, cols: 5, rows: 5 });
    expect(r).toEqual({ gridSize: 70, ...scene });
  });

  it('célula fracionária e origem deslocada caem sobre a grade da cena', () => {
    // Imagem com célula de 73,3px começando em (25, 40).
    const c = 73.3;
    const draft = { x: 25 + 2 * c, y: 40 + c, width: 5 * c, height: 5 * c, cols: 5, rows: 5 };
    const r = alignTransform(natural, draft)!;
    expect(r.gridSize).toBe(73);
    expect(Math.abs(r.mapOffsetX)).toBeLessThanOrEqual(36.5);
    // Linhas da imagem, inclusive longe da medição, viram linhas da grade.
    for (const k of [0, 1, 10, 26]) {
      const p = mapped(natural, r, 25 + k * c, 40 + Math.min(k, 19) * c);
      expect(offGrid(p.x, r.gridSize)).toBeLessThan(0.5);
      expect(offGrid(p.y, r.gridSize)).toBeLessThan(0.5);
    }
  });

  it('realinhar uma cena já alinhada (com deslocamento) é idempotente', () => {
    const c = 73.3;
    const first = alignTransform(natural, {
      x: 25,
      y: 40,
      width: 10 * c,
      height: 10 * c,
      cols: 10,
      rows: 10,
    })!;
    const g = first.gridSize;
    const again = alignTransform(first, {
      x: 3 * g,
      y: 2 * g,
      width: 5 * g,
      height: 5 * g,
      cols: 5,
      rows: 5,
    });
    expect(again).toEqual(first);
  });

  it('escala cada eixo por conta própria', () => {
    const scene = { width: 1400, height: 1440, mapOffsetX: 0, mapOffsetY: 0 };
    const r = alignTransform(scene, { x: 0, y: 0, width: 700, height: 720, cols: 10, rows: 10 })!;
    expect(r.gridSize).toBe(71);
    expect(r.width).toBe(1420);
    expect(r.height).toBe(1420);
  });

  it('recusa cena fora dos limites e célula pequena demais', () => {
    const huge = { width: 20_000, height: 1000, mapOffsetX: 0, mapOffsetY: 0 };
    // Célula de 8px sobe para 10px: a cena passaria de 20.000px.
    expect(
      alignTransform(huge, { x: 0, y: 0, width: 80, height: 80, cols: 10, rows: 10 }),
    ).toBeNull();
    const small = { width: 110, height: 110, mapOffsetX: 0, mapOffsetY: 0 };
    // Célula de 600px desce para 500px: a cena ficaria abaixo de 100px.
    expect(
      alignTransform(small, { x: 0, y: 0, width: 600, height: 600, cols: 1, rows: 1 }),
    ).toBeNull();
    expect(
      alignTransform(natural, { x: 0, y: 0, width: 6, height: 6, cols: 2, rows: 2 }),
    ).toBeNull();
  });
});

describe('restoreTransform', () => {
  it('volta ao tamanho natural, dentro dos limites', () => {
    expect(restoreTransform({ width: 1234.4, height: 50 })).toEqual({
      mapOffsetX: 0,
      mapOffsetY: 0,
      width: 1234,
      height: 100,
    });
  });
});
