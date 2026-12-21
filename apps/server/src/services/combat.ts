/**
 * Regras puras do combate (RN-060..065): ordem dos turnos, avanço e volta, e
 * quando os efeitos com duração contam. Nada aqui fala com banco ou socket.
 */

export interface OrderInput {
  id: number;
  initiative: number | null;
  tiebreak: number | null;
  sort: number;
  defeated: boolean;
}

/** Maior iniciativa primeiro; sem iniciativa vai para o fim. Empate: desempate, ordem de entrada, id. */
export function turnOrder<T extends OrderInput>(list: readonly T[]): T[] {
  const desc = (a: number | null, b: number | null) => {
    if (a === b) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return b - a;
  };
  return [...list].sort(
    (a, b) =>
      desc(a.initiative, b.initiative) ||
      desc(a.tiebreak, b.tiebreak) ||
      a.sort - b.sort ||
      a.id - b.id,
  );
}

export interface TurnPosition {
  round: number;
  activeId: number | null;
}

export interface TurnMove extends TurnPosition {
  /** Posição do novo ativo na ordem (para a marca d'água). */
  ordinal: number;
  /** Começou uma rodada nova. */
  newRound: boolean;
}

/** Próximo turno, pulando os derrotados. Sem ninguém apto, fica onde está. */
export function nextTurn(order: readonly OrderInput[], pos: TurnPosition): TurnMove {
  const idx = pos.activeId === null ? -1 : order.findIndex((c) => c.id === pos.activeId);
  for (let i = idx + 1; i < order.length; i++) {
    if (!order[i]!.defeated) {
      const round = Math.max(pos.round, 1);
      return { round, activeId: order[i]!.id, ordinal: i, newRound: round !== pos.round };
    }
  }
  const first = order.findIndex((c) => !c.defeated);
  if (first < 0) return { ...pos, ordinal: idx, newRound: false };
  // Primeiro turno do combate (ninguém ativo) ainda é a rodada 1.
  const round = pos.activeId === null ? Math.max(pos.round, 1) : pos.round + 1;
  return { round, activeId: order[first]!.id, ordinal: first, newRound: round !== pos.round };
}

/** Turno anterior; no primeiro turno da rodada 1, fica onde está. */
export function prevTurn(order: readonly OrderInput[], pos: TurnPosition): TurnMove {
  const idx = order.findIndex((c) => c.id === pos.activeId);
  for (let i = idx - 1; i >= 0; i--) {
    if (!order[i]!.defeated) return { ...pos, activeId: order[i]!.id, ordinal: i, newRound: false };
  }
  if (pos.round <= 1) return { ...pos, ordinal: idx, newRound: false };
  for (let i = order.length - 1; i >= 0; i--) {
    if (!order[i]!.defeated) {
      return { round: pos.round - 1, activeId: order[i]!.id, ordinal: i, newRound: false };
    }
  }
  return { ...pos, ordinal: idx, newRound: false };
}

/** A posição nova passa da mais avançada já alcançada? Só então os efeitos contam. */
export function beyondHighWater(
  move: { round: number; ordinal: number },
  high: { round: number; ordinal: number },
): boolean {
  return move.round > high.round || (move.round === high.round && move.ordinal > high.ordinal);
}

export interface TickEffect {
  id: number;
  unit: 'rounds' | 'turns';
  remaining: number;
  /** Combatente em cujo início de turno as rodadas contam. */
  anchorCombatantId: number | null;
  /** Combatentes que carregam o efeito. */
  carriers: number[];
  appliedRound: number | null;
  appliedTurnId: number | null;
}

export interface TurnEvents {
  /** Combatente cujo turno terminou (e a rodada em que terminou). */
  ended: number | null;
  endedRound: number;
  /** Combatente cujo turno começou. */
  started: number | null;
  newRound: boolean;
  /** Combatentes aptos (no combate e não derrotados). */
  present: ReadonlySet<number>;
}

/**
 * Quanto falta de cada efeito depois de uma passagem de turno (0 = acabou).
 * - rodadas: contam no início do turno da âncora (ou de quem carrega); sem
 *   âncora apta, no início de cada rodada;
 * - turnos: contam no fim do turno de quem carrega, exceto no turno em que
 *   o efeito foi aplicado; sem portador apto, no início de cada rodada.
 */
export function tickEffects(list: readonly TickEffect[], ev: TurnEvents): Map<number, number> {
  const out = new Map<number, number>();
  for (const e of list) {
    let ticks = false;
    if (e.unit === 'rounds') {
      const anchor = [e.anchorCombatantId, ...e.carriers].find(
        (id): id is number => id !== null && ev.present.has(id),
      );
      ticks = anchor !== undefined ? ev.started === anchor : ev.newRound;
    } else {
      const carriers = e.carriers.filter((id) => ev.present.has(id));
      if (carriers.length === 0) ticks = ev.newRound;
      else if (ev.ended !== null && carriers.includes(ev.ended)) {
        ticks = !(e.appliedRound === ev.endedRound && e.appliedTurnId === ev.ended);
      }
    }
    if (ticks) out.set(e.id, Math.max(0, e.remaining - 1));
  }
  return out;
}
