import type { FloorDto, SceneDto, SceneMood, TableBackground } from '@vttrpg/shared';

/**
 * Imagens dos fundos de mesa prontos, em `public/tables/`. Para trocar a arte,
 * substitua o arquivo (1920×1080) e, se mudar a extensão, ajuste aqui.
 */
export const TABLE_BACKGROUND_URLS: Record<TableBackground, string> = {
  wood: '/tables/wood.svg',
  felt: '/tables/felt.svg',
  leather: '/tables/leather.svg',
  stone: '/tables/stone.svg',
};

/** Imagem de fundo da cena: o mapa do andar ou, na mesa, o fundo pronto. */
export function backdropUrl(scene: SceneDto, floor: FloorDto | null): string | null {
  if (floor?.mapUrl) return floor.mapUrl;
  if (scene.kind === 'theater' && scene.background) {
    return TABLE_BACKGROUND_URLS[scene.background];
  }
  return null;
}

/** Camada de clima por cima da cena (CSS), do mais claro ao mais escuro. */
export const MOOD_STYLES: Record<Exclude<SceneMood, 'none'>, string> = {
  day: 'radial-gradient(ellipse at 50% 30%, rgba(255, 244, 214, 0.22), rgba(255, 236, 190, 0.08) 60%, rgba(0, 0, 0, 0.12))',
  dusk: 'radial-gradient(ellipse at 50% 40%, rgba(255, 150, 80, 0.12), rgba(120, 40, 90, 0.28) 65%, rgba(20, 8, 30, 0.55))',
  night:
    'radial-gradient(ellipse at 50% 45%, rgba(40, 70, 140, 0.18), rgba(10, 20, 60, 0.5) 60%, rgba(0, 0, 10, 0.78))',
  candle:
    'radial-gradient(circle at 50% 55%, rgba(255, 190, 90, 0.18), rgba(120, 50, 0, 0.3) 45%, rgba(10, 4, 0, 0.82) 85%)',
};
