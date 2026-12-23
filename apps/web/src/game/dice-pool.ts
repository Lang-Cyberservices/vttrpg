/** Dados do menu da barra esquerda. */
export const TRAY_DICE = [4, 6, 8, 10, 12, 20, 100] as const;
export type TrayDie = (typeof TRAY_DICE)[number];

/** Quantos de cada dado foram juntados (Shift+clique). */
export type DicePool = Partial<Record<TrayDie, number>>;

const term = (sides: TrayDie, count: number): string => `${count}d${sides === 100 ? '%' : sides}`;

/**
 * Expressão para o servidor ("3d6+1d8-2"), ou null se não houver dado.
 * d100 vira d% (mesma coisa para o parser, e é como se costuma escrever).
 */
export function buildExpression(pool: DicePool, modifier = 0): string | null {
  const parts = TRAY_DICE.flatMap((s) => (pool[s] ? [term(s, pool[s])] : []));
  if (!parts.length) return null;
  const mod = Math.trunc(modifier);
  return parts.join('+') + (mod > 0 ? `+${mod}` : mod < 0 ? `${mod}` : '');
}

/** Texto do conjunto, para mostrar: "3d6 + 1d8 - 2". */
export function describePool(pool: DicePool, modifier = 0): string {
  return buildExpression(pool, modifier)?.replace(/([+-])/g, ' $1 ') ?? '';
}
