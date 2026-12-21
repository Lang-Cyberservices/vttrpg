/**
 * Andares, paredes, portas e luzes de uma cena (RN-073/RN-074), e a
 * configuração de visão. Coordenadas em pixels da cena; raios de luz e de
 * visão em unidades da cena (`gridDistance`), como a régua.
 */
import { z } from 'zod';

const Id = z.number().int().positive();
const Coord = z.number().finite().min(-1_000_000).max(1_000_000);
const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const Radius = z.number().min(0).max(10_000);

export const MAX_FLOORS = 10;
export const MAX_WALLS_PER_SCENE = 5000;
export const MAX_WALLS_PER_CALL = 200;
export const MAX_LIGHTS_PER_SCENE = 500;

// ---------- Visão da cena ----------

export const AMBIENTS = ['bright', 'dim', 'dark'] as const;
export type AmbientLight = (typeof AMBIENTS)[number];

export const SceneVisionSchema = z.object({
  /** Visão dinâmica: jogadores só veem o que as fontes deles enxergam. */
  enabled: z.boolean(),
  /** Luz ambiente: no escuro, só luzes e visão no escuro revelam. */
  ambient: z.enum(AMBIENTS),
  /** Lembrar áreas já vistas (desenhadas escurecidas). */
  exploration: z.boolean(),
});
export type SceneVision = z.infer<typeof SceneVisionSchema>;
export const DEFAULT_SCENE_VISION: SceneVision = {
  enabled: false,
  ambient: 'bright',
  exploration: false,
};

/** RN-076: o mestre pode travar o movimento dos jogadores na cena. */
export const SCENE_MOVEMENT = ['free', 'locked'] as const;
export type SceneMovement = (typeof SCENE_MOVEMENT)[number];

// ---------- Andares (RN-074) ----------

export interface FloorDto {
  id: number;
  sceneId: number;
  name: string;
  sort: number;
  mapAssetId: number | null;
  mapUrl: string | null;
  version: number;
}

export const CreateFloorSchema = z.object({
  sceneId: Id,
  name: z.string().trim().min(1).max(60),
  mapAssetId: Id.nullable().default(null),
});

export const UpdateFloorSchema = z.object({
  id: Id,
  version: z.number().int().positive(),
  patch: z
    .object({
      name: z.string().trim().min(1).max(60),
      mapAssetId: Id.nullable(),
      sort: z.number().int().min(0).max(1000),
    })
    .partial(),
});

// ---------- Paredes e portas ----------

export const WALL_DOORS = ['none', 'door', 'secret'] as const;
export type WallDoor = (typeof WALL_DOORS)[number];
export const DOOR_STATES = ['closed', 'open', 'locked'] as const;
export type DoorState = (typeof DOOR_STATES)[number];

export interface WallDto {
  id: number;
  sceneId: number;
  floorId: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Bloqueia visão e luz. */
  sight: boolean;
  /** Bloqueia movimento. */
  move: boolean;
  door: WallDoor;
  doorState: DoorState;
  version: number;
}

export const WallFieldsSchema = z.object({
  x1: Coord,
  y1: Coord,
  x2: Coord,
  y2: Coord,
  sight: z.boolean(),
  move: z.boolean(),
  door: z.enum(WALL_DOORS),
  doorState: z.enum(DOOR_STATES),
});
export type WallFields = z.infer<typeof WallFieldsSchema>;

export const CreateWallsSchema = z.object({
  sceneId: Id,
  floorId: Id,
  walls: z
    .array(
      WallFieldsSchema.partial({ sight: true, move: true, door: true, doorState: true }).refine(
        (w) => w.x1 !== w.x2 || w.y1 !== w.y2,
        { message: 'Parede sem comprimento' },
      ),
    )
    .min(1)
    .max(MAX_WALLS_PER_CALL),
});
export type CreateWallsInput = z.input<typeof CreateWallsSchema>;

export const UpdateWallSchema = z.object({
  id: Id,
  version: z.number().int().positive(),
  patch: WallFieldsSchema.partial(),
});

export const DeleteWallsSchema = z.union([
  z.object({ sceneId: Id, ids: z.array(Id).min(1).max(MAX_WALLS_PER_SCENE) }),
  /** Apaga todas as paredes de um andar. */
  z.object({ sceneId: Id, floorId: Id }),
]);

export const DoorToggleSchema = z.object({ wallId: Id, state: z.enum(DOOR_STATES) });

/** Tipos de parede oferecidos na ferramenta. */
export const WALL_PRESETS = {
  wall: { sight: true, move: true, door: 'none' },
  window: { sight: false, move: true, door: 'none' },
  curtain: { sight: true, move: false, door: 'none' },
  door: { sight: true, move: true, door: 'door' },
  secret: { sight: true, move: true, door: 'secret' },
} as const satisfies Record<string, Pick<WallFields, 'sight' | 'move' | 'door'>>;
export type WallPreset = keyof typeof WALL_PRESETS;

export function wallPresetOf(w: Pick<WallFields, 'sight' | 'move' | 'door'>): WallPreset | null {
  for (const [id, p] of Object.entries(WALL_PRESETS)) {
    if (p.sight === w.sight && p.move === w.move && p.door === w.door) return id as WallPreset;
  }
  return null;
}

// ---------- Luzes ----------

export interface LightDto {
  id: number;
  sceneId: number;
  floorId: number;
  x: number;
  y: number;
  /** Raios em unidades da cena. */
  bright: number;
  dim: number;
  color: string;
  /** Intensidade da cor (0 a 1). */
  alpha: number;
  enabled: boolean;
  version: number;
}

export const LightFieldsSchema = z.object({
  x: Coord,
  y: Coord,
  bright: Radius,
  dim: Radius,
  color: Hex,
  alpha: z.number().min(0).max(1),
  enabled: z.boolean(),
});

export const CreateLightSchema = LightFieldsSchema.partial({
  bright: true,
  dim: true,
  color: true,
  alpha: true,
  enabled: true,
}).extend({ sceneId: Id, floorId: Id });
export type CreateLightInput = z.input<typeof CreateLightSchema>;

export const UpdateLightSchema = z.object({
  id: Id,
  version: z.number().int().positive(),
  patch: LightFieldsSchema.partial(),
});

// ---------- Visão, luz e exibição do token (RN-073/RN-075) ----------

export const TokenVisionSchema = z.object({
  enabled: z.boolean(),
  /** Visão no escuro, em unidades da cena; null = nenhuma. */
  range: Radius.nullable(),
});
export type TokenVision = z.infer<typeof TokenVisionSchema>;
export const DEFAULT_TOKEN_VISION: TokenVision = { enabled: false, range: null };

/** Luz que o token carrega (tocha, lanterna). */
export const TokenLightSchema = z
  .object({ bright: Radius, dim: Radius, color: Hex, alpha: z.number().min(0).max(1) })
  .nullable();
export type TokenLight = z.infer<typeof TokenLightSchema>;

/**
 * Quem vê o nome e as barras do token:
 * - always: todos;
 * - hover: todos, ao passar o mouse;
 * - owner: só donos e mestre;
 * - gm: só o mestre.
 */
export const TOKEN_DISPLAYS = ['always', 'hover', 'owner', 'gm'] as const;
export type TokenDisplay = (typeof TOKEN_DISPLAYS)[number];

/** Raio ou distância em unidades da cena → pixels. */
export function unitsToPx(scene: { gridSize: number; gridDistance: number }, units: number) {
  return (units / scene.gridDistance) * scene.gridSize;
}
