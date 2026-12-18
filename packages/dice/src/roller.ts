import { DEFAULT_LIMITS, parseDice, type DiceLimits, type DiceNode } from './parser.js';

/** Fonte de aleatoriedade: devolve um inteiro uniforme em [1, sides]. */
export type Rng = (sides: number) => number;

export interface DieResult {
  value: number;
  /** false quando descartado por kh/kl/dh/dl ou substituído por rerrolagem. */
  kept: boolean;
  /** true quando o dado foi gerado por uma explosão. */
  exploded: boolean;
  /** true quando este valor foi descartado e rerrolado. */
  rerolled: boolean;
}

export interface DiceTermResult {
  notation: string;
  count: number;
  sides: number;
  dice: DieResult[];
  subtotal: number;
}

export interface RollResult {
  /** Expressão original, normalizada (minúsculas, sem espaços extras). */
  expression: string;
  total: number;
  /** Cada termo de dados, na ordem em que aparece. */
  terms: DiceTermResult[];
  /** Representação legível: "4d6kh3[6,5,3,~1] + 5". */
  rendered: string;
}

export interface RollOptions {
  rng?: Rng;
  limits?: DiceLimits;
  /** Limite de explosões por termo, para evitar laços longos. */
  maxExplosions?: number;
}

/**
 * RNG criptográfico com amostragem por rejeição (sem viés de módulo).
 * Funciona no Node 24 e nos navegadores via globalThis.crypto.
 */
export const cryptoRng: Rng = (sides) => {
  if (sides === 1) return 1;
  const range = 2 ** 32;
  const limit = range - (range % sides);
  const buf = new Uint32Array(1);
  for (;;) {
    globalThis.crypto.getRandomValues(buf);
    const n = buf[0]!;
    if (n < limit) return (n % sides) + 1;
  }
};

/** RNG determinístico para testes: devolve os valores na ordem dada. */
export function sequenceRng(values: number[]): Rng {
  let i = 0;
  return (sides) => {
    if (i >= values.length) throw new Error('sequenceRng: valores esgotados');
    const v = values[i++]!;
    if (v < 1 || v > sides) throw new Error(`sequenceRng: ${v} fora de [1, ${sides}]`);
    return v;
  };
}

export function roll(expression: string, options: RollOptions = {}): RollResult {
  const rng = options.rng ?? cryptoRng;
  const limits = options.limits ?? DEFAULT_LIMITS;
  const maxExplosions = options.maxExplosions ?? 100;
  const ast = parseDice(expression, limits);
  const terms: DiceTermResult[] = [];

  const evaluate = (node: DiceNode): { value: number; text: string } => {
    switch (node.type) {
      case 'number':
        return { value: node.value, text: String(node.value) };
      case 'group': {
        const inner = evaluate(node.inner);
        return { value: inner.value, text: `(${inner.text})` };
      }
      case 'negate': {
        const inner = evaluate(node.operand);
        return { value: -inner.value, text: `-${inner.text}` };
      }
      case 'binary': {
        const l = evaluate(node.left);
        const r = evaluate(node.right);
        let value: number;
        switch (node.op) {
          case '+':
            value = l.value + r.value;
            break;
          case '-':
            value = l.value - r.value;
            break;
          case '*':
            value = l.value * r.value;
            break;
          case '/':
            if (r.value === 0) throw new RangeError('Divisão por zero');
            // Divisão inteira arredondando para baixo, convenção comum em RPG.
            value = Math.floor(l.value / r.value);
            break;
        }
        return { value, text: `${l.text} ${node.op} ${r.text}` };
      }
      case 'dice': {
        const term = rollTerm(node, rng, maxExplosions);
        terms.push(term);
        const shown = term.dice.map((d) => (d.kept ? String(d.value) : `~${d.value}`)).join(',');
        return { value: term.subtotal, text: `${node.notation}[${shown}]` };
      }
    }
  };

  const { value, text } = evaluate(ast);
  return {
    expression: expression.trim().toLowerCase().replace(/\s+/g, ''),
    total: value,
    terms,
    rendered: text,
  };
}

function rollTerm(
  node: Extract<DiceNode, { type: 'dice' }>,
  rng: Rng,
  maxExplosions: number,
): DiceTermResult {
  const explode = node.modifiers.some((m) => m.kind === 'explode');
  const reroll = node.modifiers.find((m) => m.kind === 'reroll');
  const dice: DieResult[] = [];
  let explosions = 0;

  const rollOne = (exploded: boolean): void => {
    let value = rng(node.sides);
    if (reroll && value <= reroll.threshold) {
      dice.push({ value, kept: false, exploded, rerolled: true });
      value = rng(node.sides);
    }
    dice.push({ value, kept: true, exploded, rerolled: false });
    if (explode && value === node.sides && explosions < maxExplosions) {
      explosions++;
      rollOne(true);
    }
  };

  for (let i = 0; i < node.count; i++) rollOne(false);

  const keepDrop = node.modifiers.find((m) => 'count' in m);
  if (keepDrop && 'count' in keepDrop) {
    const active = dice.filter((d) => d.kept);
    // Ordena por valor; empates mantêm a ordem original (sort é estável).
    const ascending = [...active].sort((a, b) => a.value - b.value);
    let discard: DieResult[] = [];
    switch (keepDrop.kind) {
      case 'keepHighest':
        discard = ascending.slice(0, Math.max(0, active.length - keepDrop.count));
        break;
      case 'keepLowest':
        discard = ascending.slice(keepDrop.count);
        break;
      case 'dropHighest':
        discard = ascending.slice(Math.max(0, active.length - keepDrop.count));
        break;
      case 'dropLowest':
        discard = ascending.slice(0, keepDrop.count);
        break;
    }
    for (const d of discard) d.kept = false;
  }

  const subtotal = dice.filter((d) => d.kept).reduce((sum, d) => sum + d.value, 0);
  return { notation: node.notation, count: node.count, sides: node.sides, dice, subtotal };
}
