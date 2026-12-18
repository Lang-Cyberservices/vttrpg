import { FormulaError, parseFormula, type FormulaNode } from './parser.js';

/** Resolve o valor numérico de uma referência (ex.: "abilities.str.value"). */
export type Resolver = (path: string) => number | undefined;

const FUNCTIONS: Record<string, { arity: [number, number]; fn: (...a: number[]) => number }> = {
  floor: { arity: [1, 1], fn: Math.floor },
  ceil: { arity: [1, 1], fn: Math.ceil },
  round: { arity: [1, 1], fn: Math.round },
  trunc: { arity: [1, 1], fn: Math.trunc },
  abs: { arity: [1, 1], fn: Math.abs },
  sign: { arity: [1, 1], fn: Math.sign },
  sqrt: { arity: [1, 1], fn: Math.sqrt },
  min: { arity: [1, 32], fn: Math.min },
  max: { arity: [1, 32], fn: Math.max },
  clamp: { arity: [3, 3], fn: (v, lo, hi) => Math.min(Math.max(v, lo), hi) },
};

export const FORMULA_FUNCTIONS = Object.freeze(Object.keys(FUNCTIONS));

export function evaluateFormula(formula: string | FormulaNode, resolve: Resolver): number {
  const node = typeof formula === 'string' ? parseFormula(formula) : formula;
  const result = evalNode(node, resolve);
  if (!Number.isFinite(result)) throw new FormulaError('Resultado não é um número finito');
  return result;
}

function evalNode(node: FormulaNode, resolve: Resolver): number {
  switch (node.type) {
    case 'number':
      return node.value;
    case 'ref': {
      const v = resolve(node.path);
      if (v === undefined) throw new FormulaError(`Referência desconhecida '${node.path}'`);
      return v;
    }
    case 'unary': {
      const v = evalNode(node.operand, resolve);
      if (node.op === '-') return -v;
      if (node.op === '!') return v ? 0 : 1;
      return v;
    }
    case 'ternary':
      return evalNode(node.cond, resolve)
        ? evalNode(node.then, resolve)
        : evalNode(node.else, resolve);
    case 'call': {
      const def = Object.hasOwn(FUNCTIONS, node.fn) ? FUNCTIONS[node.fn] : undefined;
      if (!def) throw new FormulaError(`Função desconhecida '${node.fn}'`);
      const [lo, hi] = def.arity;
      if (node.args.length < lo || node.args.length > hi) {
        throw new FormulaError(`'${node.fn}' recebe de ${lo} a ${hi} argumento(s)`);
      }
      return def.fn(...node.args.map((a) => evalNode(a, resolve)));
    }
    case 'binary': {
      // && e || com curto-circuito
      if (node.op === '&&') {
        return evalNode(node.left, resolve) && evalNode(node.right, resolve) ? 1 : 0;
      }
      if (node.op === '||') {
        return evalNode(node.left, resolve) || evalNode(node.right, resolve) ? 1 : 0;
      }
      const l = evalNode(node.left, resolve);
      const r = evalNode(node.right, resolve);
      switch (node.op) {
        case '+':
          return l + r;
        case '-':
          return l - r;
        case '*':
          return l * r;
        case '/':
          if (r === 0) throw new FormulaError('Divisão por zero');
          return l / r;
        case '%':
          if (r === 0) throw new FormulaError('Divisão por zero');
          return l % r;
        case '^':
          return l ** r;
        case '<':
          return l < r ? 1 : 0;
        case '<=':
          return l <= r ? 1 : 0;
        case '>':
          return l > r ? 1 : 0;
        case '>=':
          return l >= r ? 1 : 0;
        case '==':
          return l === r ? 1 : 0;
        case '!=':
          return l !== r ? 1 : 0;
      }
    }
  }
}

/** Lista as referências usadas por uma fórmula, sem repetição. */
export function formulaDependencies(formula: string | FormulaNode): string[] {
  const node = typeof formula === 'string' ? parseFormula(formula) : formula;
  const deps = new Set<string>();
  const walk = (n: FormulaNode): void => {
    switch (n.type) {
      case 'ref':
        deps.add(n.path);
        break;
      case 'unary':
        walk(n.operand);
        break;
      case 'binary':
        walk(n.left);
        walk(n.right);
        break;
      case 'ternary':
        walk(n.cond);
        walk(n.then);
        walk(n.else);
        break;
      case 'call':
        n.args.forEach(walk);
        break;
      case 'number':
        break;
    }
  };
  walk(node);
  return [...deps];
}

/**
 * Calcula campos derivados (RN-034/RN-035) na ordem certa.
 * `derived` mapeia caminho -> fórmula; `base` são os valores editáveis.
 * Lança FormulaError em ciclo ou referência desconhecida.
 */
export function computeDerived(
  derived: Record<string, string>,
  base: Record<string, number>,
): Record<string, number> {
  const parsed = new Map<string, FormulaNode>();
  for (const [path, src] of Object.entries(derived)) {
    if (Object.hasOwn(base, path)) {
      throw new FormulaError(`'${path}' é derivado e não pode ser editado diretamente`);
    }
    parsed.set(path, parseFormula(src));
  }

  const values: Record<string, number> = { ...base };
  const state = new Map<string, 'visiting' | 'done'>();

  const visit = (path: string, chain: string[]): void => {
    const s = state.get(path);
    if (s === 'done') return;
    if (s === 'visiting') {
      throw new FormulaError(`Ciclo entre campos derivados: ${[...chain, path].join(' -> ')}`);
    }
    state.set(path, 'visiting');
    const node = parsed.get(path)!;
    for (const dep of formulaDependencies(node)) {
      if (parsed.has(dep)) visit(dep, [...chain, path]);
    }
    values[path] = evaluateFormula(node, (p) => (Object.hasOwn(values, p) ? values[p] : undefined));
    state.set(path, 'done');
  };

  for (const path of parsed.keys()) visit(path, []);
  return values;
}
