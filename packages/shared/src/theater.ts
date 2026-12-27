/**
 * Modo teatro (teatro da mente): uma cena sem grade, com um fundo de mesa,
 * onde as coisas só "estão na mesa". É a cena inicial de toda campanha.
 */
import { z } from 'zod';

const Id = z.number().int().positive();

/** `map`: cena tática com grade. `theater`: mesa sem grade (teatro da mente). */
export const SCENE_KINDS = ['map', 'theater'] as const;
export type SceneKind = (typeof SCENE_KINDS)[number];

/** Fundos de mesa prontos; o cliente sabe onde está a imagem de cada um. */
export const TABLE_BACKGROUNDS = ['wood', 'felt', 'leather', 'stone'] as const;
export type TableBackground = (typeof TABLE_BACKGROUNDS)[number];

/** Clima da cena: um tom sobre a imagem. */
export const SCENE_MOODS = ['none', 'day', 'dusk', 'night', 'candle'] as const;
export type SceneMood = (typeof SCENE_MOODS)[number];

/** Tamanho e grade (invisível) de uma cena de teatro. */
export const THEATER_SCENE = {
  width: 1920,
  height: 1080,
  /** Tamanho de 1 unidade de token, em px: um cartão de 1×1 tem 100 px. */
  gridSize: 100,
  gridType: 'none',
  background: 'wood',
} as const satisfies {
  width: number;
  height: number;
  gridSize: number;
  gridType: 'none';
  background: TableBackground;
};

/** `token`: peça ou cartão de personagem. `handout`: imagem solta na mesa. */
export const TOKEN_KINDS = ['token', 'handout'] as const;
export type TokenKind = (typeof TOKEN_KINDS)[number];

/** Imagem mostrada em destaque para todos que estão na cena. */
export const SpotlightSchema = z.object({
  imageAssetId: Id,
  title: z.string().trim().max(120),
});
export type SpotlightInput = z.infer<typeof SpotlightSchema>;

export interface SpotlightDto extends SpotlightInput {
  imageUrl: string;
}

/** Personagem com que um jogador está sentado à mesa. */
export interface SeatDto {
  actorId: number;
  name: string;
  imageUrl: string | null;
}

/** Jogador escolhe o próprio personagem; o mestre escolhe o de qualquer um. */
export const SetSeatSchema = z.object({
  userId: Id.optional(),
  actorId: Id.nullable(),
});
