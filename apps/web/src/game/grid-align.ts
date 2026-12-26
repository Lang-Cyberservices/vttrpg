/**
 * Alinhar a grade da cena à grade desenhada na imagem do mapa. A grade da
 * cena não sai de (0,0) nem deixa de ter célula inteira: quem se ajusta é a
 * imagem, escalada e deslocada (`mapOffsetX/Y`, `width`, `height`). Assim
 * nenhum encaixe de token, parede ou névoa precisa conhecer o alinhamento.
 */

type Point = { x: number; y: number };

/** Retângulo medido sobre a imagem (px da cena), cobrindo `cols × rows` células. */
export interface AlignDraft {
  x: number;
  y: number;
  width: number;
  height: number;
  cols: number;
  rows: number;
}

export interface SceneFrame {
  width: number;
  height: number;
  mapOffsetX: number;
  mapOffsetY: number;
}

export interface AlignResult extends SceneFrame {
  gridSize: number;
}

export const MIN_GRID = 10;
export const MAX_GRID = 500;
export const MIN_SCENE = 100;
export const MAX_SCENE = 20_000;

/** Quantas células cabem em `len`, supondo a grade atual mais ou menos certa. */
export function guessCount(len: number, gridSize: number): number {
  return Math.max(1, Math.round(len / gridSize));
}

/** Rascunho a partir do arraste, em qualquer direção. */
export function draftFromDrag(from: Point, to: Point, gridSize: number): AlignDraft {
  const width = Math.abs(to.x - from.x);
  const height = Math.abs(to.y - from.y);
  return {
    x: Math.min(from.x, to.x),
    y: Math.min(from.y, to.y),
    width,
    height,
    cols: guessCount(width, gridSize),
    rows: guessCount(height, gridSize),
  };
}

export function cellOf(d: AlignDraft): { w: number; h: number } {
  return { w: d.width / d.cols, h: d.height / d.rows };
}

/** Ajuste fino: muda o tamanho da célula mantendo a origem. */
export function resizeCell(d: AlignDraft, dw: number, dh = dw): AlignDraft {
  const { w, h } = cellOf(d);
  return {
    ...d,
    width: Math.max(1, w + dw) * d.cols,
    height: Math.max(1, h + dh) * d.rows,
  };
}

/** O retângulo cobre pelo menos uma célula de tamanho útil. */
export function isUsable(d: AlignDraft): boolean {
  const { w, h } = cellOf(d);
  return d.cols >= 1 && d.rows >= 1 && w >= 4 && h >= 4;
}

/** Resto em (−g/2, g/2]: corta ou acrescenta menos de meia célula na borda. */
function centeredMod(v: number, g: number): number {
  let r = ((v % g) + g) % g;
  if (r > g / 2) r -= g;
  return r;
}

/**
 * Nova moldura da cena para que a grade da imagem coincida com a da cena.
 * A célula final é a medida arredondada; cada eixo escala por conta própria
 * (corrige imagens levemente esticadas). Devolve null se a cena resultante
 * passar dos limites aceitos pelo servidor.
 */
export function alignTransform(scene: SceneFrame, d: AlignDraft): AlignResult | null {
  if (!isUsable(d)) return null;
  const cell = cellOf(d);
  const gridSize = Math.min(MAX_GRID, Math.max(MIN_GRID, Math.round((cell.w + cell.h) / 2)));
  const axis = (origin: number, size: number, offset: number, c: number) => {
    const s = gridSize / c;
    // Origem medida, já na escala nova, relativa ao canto da imagem.
    const u = (origin - offset) * s;
    const off = round3(centeredMod(-u, gridSize));
    return { off, len: Math.round(off + (size - offset) * s) };
  };
  const x = axis(d.x, scene.width, scene.mapOffsetX, cell.w);
  const y = axis(d.y, scene.height, scene.mapOffsetY, cell.h);
  const fits = (n: number) => n >= MIN_SCENE && n <= MAX_SCENE;
  if (!fits(x.len) || !fits(y.len)) return null;
  return { gridSize, mapOffsetX: x.off, mapOffsetY: y.off, width: x.len, height: y.len };
}

/** Volta a imagem ao tamanho natural, sem deslocamento. */
export function restoreTransform(natural: { width: number; height: number }): SceneFrame {
  const clamp = (n: number) => Math.min(MAX_SCENE, Math.max(MIN_SCENE, Math.round(n)));
  return {
    mapOffsetX: 0,
    mapOffsetY: 0,
    width: clamp(natural.width),
    height: clamp(natural.height),
  };
}

const round3 = (n: number) => Math.round(n * 1000) / 1000 || 0;
