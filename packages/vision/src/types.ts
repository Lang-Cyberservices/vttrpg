/** Ponto em pixels da cena. */
export interface Vec {
  x: number;
  y: number;
}

export type DoorKind = 'none' | 'door' | 'secret';
export type DoorState = 'closed' | 'open' | 'locked';

/** Segmento de parede, com o que ele bloqueia e, se for porta, o estado. */
export interface WallLike {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Bloqueia visão e luz. */
  sight: boolean;
  /** Bloqueia movimento. */
  move: boolean;
  door: DoorKind;
  doorState: DoorState;
}

export type Ambient = 'bright' | 'dim' | 'dark';

/** Fonte de luz já em pixels (luz da cena ou tocha de um token). */
export interface LightSource {
  x: number;
  y: number;
  /** Raios em pixels. */
  bright: number;
  dim: number;
  floorId: number;
}

/** Token visto pela regra de visibilidade, em pixels. */
export interface SightToken {
  id: number;
  /** Canto superior esquerdo. */
  x: number;
  y: number;
  width: number;
  height: number;
  floorId: number;
  vision: {
    enabled: boolean;
    /** Visão no escuro em pixels; null = nenhuma. */
    range: number | null;
  };
}

export interface FogLike {
  enabled: boolean;
  ops: readonly { t: 'reveal' | 'hide'; x: number; y: number; w: number; h: number }[];
}
