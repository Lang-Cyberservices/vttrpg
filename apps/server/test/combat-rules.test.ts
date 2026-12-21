import { describe, expect, it } from 'vitest';
import {
  beyondHighWater,
  nextTurn,
  prevTurn,
  tickEffects,
  turnOrder,
  type TickEffect,
} from '../src/services/combat.js';

const c = (
  id: number,
  initiative: number | null,
  extra: Partial<{ tiebreak: number; defeated: boolean; sort: number }> = {},
) => ({
  id,
  initiative,
  tiebreak: extra.tiebreak ?? null,
  sort: extra.sort ?? id,
  defeated: extra.defeated ?? false,
});

describe('ordem dos turnos', () => {
  it('maior iniciativa primeiro, desempate, sem iniciativa no fim', () => {
    const order = turnOrder([
      c(1, 10),
      c(2, null),
      c(3, 15),
      c(4, 10, { tiebreak: 3 }),
      c(5, 10, { tiebreak: 1 }),
    ]);
    expect(order.map((x) => x.id)).toEqual([3, 4, 5, 1, 2]);
  });

  it('avança pulando derrotados e vira a rodada', () => {
    const order = [c(1, 20), c(2, 15, { defeated: true }), c(3, 10)];
    const start = nextTurn(order, { round: 0, activeId: null });
    expect(start).toMatchObject({ round: 1, activeId: 1, ordinal: 0, newRound: true });
    const a = nextTurn(order, start);
    expect(a).toMatchObject({ round: 1, activeId: 3, ordinal: 2, newRound: false });
    const b = nextTurn(order, a);
    expect(b).toMatchObject({ round: 2, activeId: 1, newRound: true });
    expect(prevTurn(order, b)).toMatchObject({ round: 1, activeId: 3 });
    expect(prevTurn(order, start)).toMatchObject({ round: 1, activeId: 1 });
  });

  it("marca d'água", () => {
    expect(beyondHighWater({ round: 2, ordinal: 0 }, { round: 1, ordinal: 3 })).toBe(true);
    expect(beyondHighWater({ round: 1, ordinal: 3 }, { round: 1, ordinal: 3 })).toBe(false);
    expect(beyondHighWater({ round: 1, ordinal: 2 }, { round: 1, ordinal: 3 })).toBe(false);
  });
});

describe('contagem dos efeitos', () => {
  const eff = (e: Partial<TickEffect>): TickEffect => ({
    id: 1,
    unit: 'rounds',
    remaining: 2,
    anchorCombatantId: null,
    carriers: [],
    appliedRound: null,
    appliedTurnId: null,
    ...e,
  });
  const present = new Set([1, 2, 3]);

  it('rodadas: no início do turno da âncora; sem âncora apta, na virada da rodada', () => {
    const e = eff({ anchorCombatantId: 1, carriers: [3] });
    expect(
      tickEffects([e], { ended: 3, endedRound: 1, started: 1, newRound: true, present }).get(1),
    ).toBe(1);
    expect(
      tickEffects([e], { ended: 1, endedRound: 1, started: 2, newRound: false, present }).size,
    ).toBe(0);
    const orphan = eff({ anchorCombatantId: 9, carriers: [9] });
    expect(
      tickEffects([orphan], { ended: 3, endedRound: 1, started: 1, newRound: true, present }).get(
        1,
      ),
    ).toBe(1);
    expect(
      tickEffects([orphan], { ended: 1, endedRound: 1, started: 2, newRound: false, present }).size,
    ).toBe(0);
  });

  it('turnos: no fim do turno de quem carrega, exceto no turno em que foi aplicado', () => {
    const e = eff({
      unit: 'turns',
      remaining: 1,
      carriers: [2],
      appliedRound: 1,
      appliedTurnId: 2,
    });
    expect(
      tickEffects([e], { ended: 2, endedRound: 1, started: 3, newRound: false, present }).size,
    ).toBe(0);
    expect(
      tickEffects([e], { ended: 2, endedRound: 2, started: 3, newRound: false, present }).get(1),
    ).toBe(0);
    expect(
      tickEffects([e], { ended: 1, endedRound: 2, started: 2, newRound: false, present }).size,
    ).toBe(0);
  });
});
