import type { RollResult } from '@vttrpg/dice';
import type { ShapeId } from './shapes.js';

/** Um dado a animar. */
export interface DieSpec {
  shape: ShapeId;
  /** Valor sorteado, em 1..faces da forma. */
  value: number;
  /** Texto de cada valor: `names[v - 1]` é o que aparece na face de valor v. */
  names: string[];
  /** Descartado (kh/kl/dh/dl) ou rerrolado: aparece esmaecido. */
  dim: boolean;
}

export interface RollPlan {
  dice: DieSpec[];
  /** true quando havia mais dados do que o limite (o resto fica só no chat). */
  truncated: boolean;
}

/** Máximo de dados animados por rolagem. */
export const MAX_ANIMATED_DICE = 30;

const STANDARD: Partial<Record<number, ShapeId>> = {
  4: 'd4',
  6: 'd6',
  8: 'd8',
  10: 'd10',
  12: 'd12',
  20: 'd20',
};

const numbers = (n: number): string[] => Array.from({ length: n }, (_, i) => String(i + 1));
/** d100 = dois d10: dezenas "10".."90","00" e unidades "1".."9","0". */
const TENS = [...numbers(9).map((s) => `${s}0`), '00'];
const UNITS = [...numbers(9), '0'];

/**
 * Converte o resultado do servidor nos dados a animar. Lados fora do padrão
 * (d3, d7, d1000…) não têm forma e ficam só no chat.
 */
export function planRoll(roll: RollResult, max = MAX_ANIMATED_DICE): RollPlan {
  const dice: DieSpec[] = [];
  let truncated = false;
  const push = (spec: DieSpec): void => {
    if (dice.length < max) dice.push(spec);
    else truncated = true;
  };
  for (const term of roll.terms) {
    for (const die of term.dice) {
      const dim = !die.kept;
      if (term.sides === 100) {
        // 100 aparece como "00" + "0"; 7 como "00" + "7"; 42 como "40" + "2".
        const tens = Math.floor((die.value % 100) / 10);
        const units = die.value % 10;
        // O par vai inteiro ou não vai.
        if (dice.length + 2 > max) {
          truncated = true;
          continue;
        }
        push({ shape: 'd10', value: tens === 0 ? 10 : tens, names: TENS, dim });
        push({ shape: 'd10', value: units === 0 ? 10 : units, names: UNITS, dim });
        continue;
      }
      const shape = STANDARD[term.sides];
      if (!shape) continue;
      push({ shape, value: die.value, names: numbers(term.sides), dim });
    }
  }
  return { dice, truncated };
}
