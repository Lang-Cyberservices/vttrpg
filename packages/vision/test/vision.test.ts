import { describe, expect, it } from 'vitest';
import {
  VisionWorld,
  canReachDoor,
  clipToCircle,
  firstBlockingHit,
  fogCovers,
  isPointVisible,
  pointInPolygon,
  signedArea,
  visibleTokenIds,
  wallsSignature,
  type SightInput,
  type SightToken,
  type WallLike,
} from '../src/index.js';

const wall = (x1: number, y1: number, x2: number, y2: number, extra: Partial<WallLike> = {}) =>
  ({
    x1,
    y1,
    x2,
    y2,
    sight: true,
    move: true,
    door: 'none',
    doorState: 'closed',
    ...extra,
  }) as WallLike;

/** Sala 0..100 × 0..100 com uma porta na parede direita (y 40..60). */
function room(doorState: WallLike['doorState'] = 'closed', door: WallLike['door'] = 'door') {
  return [
    wall(0, 0, 100, 0),
    wall(0, 100, 100, 100),
    wall(0, 0, 0, 100),
    wall(100, 0, 100, 40),
    wall(100, 60, 100, 100),
    wall(100, 40, 100, 60, { door, doorState }),
  ];
}

const token = (id: number, x: number, y: number, extra: Partial<SightToken> = {}): SightToken => ({
  id,
  x: x - 10,
  y: y - 10,
  width: 20,
  height: 20,
  floorId: 1,
  vision: { enabled: true, range: null },
  ...extra,
});

function input(walls: WallLike[], extra: Partial<SightInput> = {}): SightInput {
  const world = new VisionWorld(walls);
  return {
    vision: { enabled: true, ambient: 'bright' },
    fog: { enabled: false, ops: [] },
    lights: [],
    world: () => world,
    ...extra,
  };
}

describe('VisionWorld', () => {
  it('de dentro de uma sala fechada vê exatamente a sala', () => {
    const w = new VisionWorld(room());
    const poly = w.visibility({ x: 50, y: 50 });
    expect(Math.abs(signedArea(poly))).toBeCloseTo(100 * 100, 3);
    expect(w.canSee({ x: 50, y: 50 }, { x: 90, y: 90 })).toBe(true);
    expect(w.canSee({ x: 50, y: 50 }, { x: 150, y: 50 })).toBe(false);
  });

  it('porta aberta deixa ver para fora; fechada não', () => {
    expect(new VisionWorld(room('open')).canSee({ x: 50, y: 50 }, { x: 150, y: 50 })).toBe(true);
    expect(new VisionWorld(room('locked')).canSee({ x: 50, y: 50 }, { x: 150, y: 50 })).toBe(false);
  });

  it('parede que só bloqueia movimento (janela) não bloqueia visão', () => {
    const walls = room().map((w) =>
      w.door !== 'none' ? { ...w, door: 'none' as const, sight: false } : w,
    );
    expect(new VisionWorld(walls).canSee({ x: 50, y: 50 }, { x: 150, y: 50 })).toBe(true);
  });

  it('sem paredes vê tudo, e paredes cruzadas não quebram a triangulação', () => {
    expect(new VisionWorld([]).canSee({ x: 0, y: 0 }, { x: 5000, y: -3000 })).toBe(true);
    const w = new VisionWorld([wall(0, 0, 100, 100), wall(0, 100, 100, 0), wall(50, -10, 50, 110)]);
    expect(w.canSee({ x: 10, y: 50 }, { x: 90, y: 50 })).toBe(false);
    expect(w.canSee({ x: 10, y: 50 }, { x: 20, y: 50 })).toBe(true);
  });

  it('assinatura ignora o que não bloqueia visão', () => {
    expect(wallsSignature(room('open'))).not.toBe(wallsSignature(room('closed')));
    expect(wallsSignature([wall(0, 0, 1, 1, { sight: false })])).toBe('');
  });

  it('desempenho: 1000 paredes e 100 consultas', () => {
    let seed = 42;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 4000;
    const walls = Array.from({ length: 1000 }, () => {
      const x = rand();
      const y = rand();
      return wall(x, y, x + rand() / 20, y + rand() / 20);
    });
    const start = performance.now();
    const w = new VisionWorld(walls);
    for (let i = 0; i < 100; i++) w.visibility({ x: rand(), y: rand() });
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

describe('geometria', () => {
  it('clipToCircle limita o polígono ao alcance', () => {
    const square = [
      { x: -100, y: -100 },
      { x: 100, y: -100 },
      { x: 100, y: 100 },
      { x: -100, y: 100 },
    ];
    const disc = clipToCircle({ x: 0, y: 0 }, square, 50);
    expect(Math.abs(signedArea(disc))).toBeGreaterThan(Math.PI * 2500 * 0.97);
    expect(Math.abs(signedArea(disc))).toBeLessThanOrEqual(Math.PI * 2500);
    // Raio maior que meio lado: os cantos ficam de fora, os lados retos entram.
    const clipped = clipToCircle({ x: 0, y: 0 }, square, 120);
    expect(pointInPolygon({ x: 99, y: 0 }, clipped)).toBe(true);
    expect(pointInPolygon({ x: 95, y: 95 }, clipped)).toBe(false);
    expect(Math.abs(signedArea(clipped))).toBeLessThan(200 * 200);
  });
});

describe('movimento', () => {
  it('parede bloqueia; porta aberta e parede só de visão não', () => {
    expect(firstBlockingHit({ x: 50, y: 50 }, { x: 150, y: 50 }, room())).toEqual({
      x: 100,
      y: 50,
    });
    expect(firstBlockingHit({ x: 50, y: 50 }, { x: 150, y: 50 }, room('open'))).toBeNull();
    expect(
      firstBlockingHit({ x: 50, y: 50 }, { x: 150, y: 50 }, [
        wall(100, 0, 100, 100, { move: false }),
      ]),
    ).toBeNull();
    expect(firstBlockingHit({ x: 50, y: 50 }, { x: 80, y: 50 }, room())).toBeNull();
  });

  it('token encostado na parede pode se afastar dela', () => {
    expect(firstBlockingHit({ x: 100, y: 20 }, { x: 50, y: 20 }, room())).toBeNull();
  });
});

describe('névoa manual', () => {
  it('começa coberta e aplica as operações em ordem', () => {
    const fog = {
      enabled: true,
      ops: [
        { t: 'reveal' as const, x: 0, y: 0, w: 100, h: 100 },
        { t: 'hide' as const, x: 40, y: 40, w: 20, h: 20 },
      ],
    };
    expect(fogCovers(fog, { x: 10, y: 10 })).toBe(false);
    expect(fogCovers(fog, { x: 50, y: 50 })).toBe(true);
    expect(fogCovers(fog, { x: 200, y: 200 })).toBe(true);
    expect(fogCovers({ ...fog, enabled: false }, { x: 200, y: 200 })).toBe(false);
  });
});

describe('quem vê o quê', () => {
  const me = token(1, 50, 50);
  const outside = token(2, 150, 50);
  const inside = token(3, 80, 80);

  it('vê o que está na sala, não o que está do lado de fora', () => {
    const ids = visibleTokenIds(input(room()), [me, outside, inside], [me], new Set([1]));
    expect([...ids].sort()).toEqual([1, 3]);
    const open = visibleTokenIds(input(room('open')), [me, outside, inside], [me], new Set([1]));
    expect([...open].sort()).toEqual([1, 2, 3]);
  });

  it('no escuro precisa de luz ou de visão no escuro', () => {
    const dark = input(room(), { vision: { enabled: true, ambient: 'dark' } });
    expect(isPointVisible(dark, [me], { x: 80, y: 80 }, 1)).toBe(false);
    const darkvision = { ...me, vision: { enabled: true, range: 60 } };
    expect(isPointVisible(dark, [darkvision], { x: 80, y: 80 }, 1)).toBe(true);
    expect(isPointVisible(dark, [darkvision], { x: 5, y: 95 }, 1)).toBe(false);
    const lit = { ...dark, lights: [{ x: 90, y: 90, bright: 10, dim: 30, floorId: 1 }] };
    expect(isPointVisible(lit, [me], { x: 80, y: 80 }, 1)).toBe(true);
    // Luz do lado de fora da sala fechada não ilumina dentro.
    const outsideLight = {
      ...dark,
      lights: [{ x: 150, y: 80, bright: 100, dim: 100, floorId: 1 }],
    };
    expect(isPointVisible(outsideLight, [me], { x: 80, y: 80 }, 1)).toBe(false);
  });

  it('andares não se enxergam', () => {
    const upstairs = token(4, 60, 60, { floorId: 2 });
    const ids = visibleTokenIds(input([]), [me, upstairs], [me], new Set([1]));
    expect([...ids]).toEqual([1]);
  });

  it('visão desligada na cena: só a névoa manual conta', () => {
    const fogged = input(room(), {
      vision: { enabled: false, ambient: 'dark' },
      fog: { enabled: true, ops: [{ t: 'reveal', x: 0, y: 0, w: 100, h: 100 }] },
    });
    const ids = visibleTokenIds(fogged, [me, outside, inside], [], new Set());
    expect([...ids].sort()).toEqual([1, 3]);
  });

  it('porta: alcançável se o meio está à vista', () => {
    const door = { x1: 100, y1: 40, x2: 100, y2: 60 };
    expect(canReachDoor(input(room()), [me], door, 1)).toBe(true);
    expect(canReachDoor(input(room()), [token(9, 50, 50, { floorId: 2 })], door, 1)).toBe(false);
    const blocked = [...room(), wall(70, 0, 70, 100)];
    expect(canReachDoor(input(blocked), [me], door, 1)).toBe(false);
  });
});
