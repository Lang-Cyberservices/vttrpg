import { CanvasTexture, SRGBColorSpace } from 'three';
import type { ShapeId } from './shapes.js';

const SIZE = 128;

/** Altura do número em relação à textura, por forma (a face cabe num círculo de raio 0,5). */
const FONT: Record<ShapeId, number> = {
  d4: 0.24,
  d6: 0.5,
  d8: 0.34,
  d10: 0.3,
  d12: 0.34,
  d20: 0.28,
};

function canvas(color: string): { el: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const el = document.createElement('canvas');
  el.width = SIZE;
  el.height = SIZE;
  const ctx = el.getContext('2d')!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, SIZE, SIZE);
  return { el, ctx };
}

/** Número branco com contorno escuro: lê bem sobre qualquer cor de jogador. */
function drawNumber(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  height: number,
  maxWidth: number,
  angle = 0,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  let px = height * SIZE;
  ctx.font = `bold ${px}px system-ui, sans-serif`;
  const w = ctx.measureText(text).width;
  if (w > maxWidth * SIZE) {
    px *= (maxWidth * SIZE) / w;
    ctx.font = `bold ${px}px system-ui, sans-serif`;
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(2, px * 0.12);
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.75)';
  ctx.fillStyle = '#fff';
  ctx.strokeText(text, 0, 0);
  ctx.fillText(text, 0, 0);
  // 6 e 9 levam um traço embaixo para não se confundirem.
  if (text === '6' || text === '9') {
    const bar = px * 0.42;
    const by = px * 0.5;
    ctx.fillRect(-bar / 2, by, bar, Math.max(2, px * 0.08));
  }
  ctx.restore();
}

function finish(el: HTMLCanvasElement): CanvasTexture {
  const tex = new CanvasTexture(el);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Textura de uma face com um número no centro. */
export function faceTexture(shape: ShapeId, color: string, text: string): CanvasTexture {
  const { el, ctx } = canvas(color);
  const h = FONT[shape];
  drawNumber(ctx, text, SIZE / 2, SIZE / 2, h, h * 1.6);
  return finish(el);
}

/**
 * Face do d4: o número de cada canto aponta para o seu vértice, e vale o
 * vértice de cima. Os cantos ficam a 90°, 210° e 330° (anti-horário).
 */
export function d4Texture(
  color: string,
  corners: readonly [string, string, string],
): CanvasTexture {
  const { el, ctx } = canvas(color);
  corners.forEach((text, k) => {
    const a = Math.PI / 2 + (k * 2 * Math.PI) / 3;
    const r = 0.27 * SIZE;
    const x = SIZE / 2 + r * Math.cos(a);
    const y = SIZE / 2 - r * Math.sin(a);
    drawNumber(ctx, text, x, y, FONT.d4, 0.3, Math.PI / 2 - a);
  });
  return finish(el);
}
