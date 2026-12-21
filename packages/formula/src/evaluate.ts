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

/**
 * Valida definições de campos derivados sem calcular nada: sintaxe, funções
 * conhecidas, referências a caminhos existentes e ciclos. Devolve um erro por
 * caminho (vazio = tudo certo). Útil ao salvar o schema de uma ficha.
 */
export function validateDerived(
  derived: Record<string, string>,
  basePaths: Iterable<string>,
): Record<string, string> {
  const errors: Record<string, string> = {};
  const known = new Set(basePaths);
  const parsed = new Map<string, FormulaNode>();
  for (const [path, src] of Object.entries(derived)) {
    if (known.has(path)) {
      errors[path] = `'${path}' é derivado e não pode ser editado diretamente`;
      continue;
    }
    try {
      parsed.set(path, parseFormula(src));
    } catch (err) {
      errors[path] = (err as Error).message;
    }
  }
  const allPaths = new Set([...known, ...Object.keys(derived)]);
  const deps = new Map<string, string[]>();
  for (const [path, node] of parsed) {
    const list = formulaDependencies(node);
    const unknown = list.find((d) => !allPaths.has(d));
    if (unknown) {
      errors[path] = `Referência desconhecida '${unknown}'`;
      continue;
    }
    const badFn = findUnknownFunction(node);
    if (badFn) {
      errors[path] = `Função desconhecida '${badFn}'`;
      continue;
    }
    deps.set(
      path,
      list.filter((d) => Object.hasOwn(derived, d)),
    );
  }

  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (path: string, chain: string[]): boolean => {
    const s = state.get(path);
    if (s === 'done') return true;
    if (s === 'visiting') {
      const cycle = [...chain.slice(chain.indexOf(path)), path].join(' -> ');
      for (const p of chain.slice(chain.indexOf(path))) {
        errors[p] ??= `Ciclo entre campos derivados: ${cycle}`;
      }
      return false;
    }
    state.set(path, 'visiting');
    for (const dep of deps.get(path) ?? []) visit(dep, [...chain, path]);
    state.set(path, 'done');
    return true;
  };
  for (const path of deps.keys()) visit(path, []);
  return errors;
}

function findUnknownFunction(node: FormulaNode): string | undefined {
  switch (node.type) {
    case 'call':
      if (!Object.hasOwn(FUNCTIONS, node.fn)) return node.fn;
      for (const a of node.args) {
        const f = findUnknownFunction(a);
        if (f) return f;
      }
      return undefined;
    case 'unary':
      return findUnknownFunction(node.operand);
    case 'binary':
      return findUnknownFunction(node.left) ?? findUnknownFunction(node.right);
    case 'ternary':
      return (
        findUnknownFunction(node.cond) ??
        findUnknownFunction(node.then) ??
        findUnknownFunction(node.else)
      );
    default:
      return undefined;
  }
}

/** Operações de modificador (RN-045, RN-065). */
export type ModifierOp = 'add' | 'set' | 'atLeast' | 'atMost';

/** Um modificador sobre um caminho numérico, vindo de um item ou efeito. */
export interface ModifierInput {
  op: ModifierOp;
  /** Fórmula do valor; pode usar os caminhos da ficha e `constants`. */
  value: string;
  /** Só para `set`: vence a maior prioridade (depois, o maior valor). */
  priority?: number;
  /** De onde veio (nome do item ou do efeito), para mostrar na ficha. */
  source: string;
  /** Valores fixos visíveis só a este modificador (ex.: `_item.ca_base`). */
  constants?: Record<string, number>;
}

export interface AppliedModifier {
  source: string;
  op: ModifierOp;
  value: number;
}

export interface DerivedResult {
  values: Record<string, number>;
  errors: Record<string, string>;
  /** Valor antes dos modificadores, só para os caminhos modificados. */
  base: Record<string, number>;
  /** Modificadores aplicados por caminho. */
  applied: Record<string, AppliedModifier[]>;
}

/**
 * Como computeDerived, mas nunca lança: um campo com erro (ou que depende de
 * um campo com erro) fica fora de `values` e ganha uma mensagem em `errors`.
 * É o que a ficha usa em tempo de jogo, onde um erro não pode derrubar o resto.
 *
 * `modifiers` entra no mesmo cálculo: o caminho modificado vira mais um nó do
 * grafo (depende das fórmulas dos modificadores), então campos derivados dele
 * veem o valor final e ciclos são detectados do mesmo jeito.
 */
export function evaluateDerived(
  derived: Record<string, string>,
  base: Record<string, number>,
  modifiers: Record<string, readonly ModifierInput[]> = {},
): DerivedResult {
  const values: Record<string, number> = {};
  for (const [k, v] of Object.entries(base)) if (!Object.hasOwn(derived, k)) values[k] = v;
  const errors: Record<string, string> = {};
  const baseOut: Record<string, number> = {};
  const applied: Record<string, AppliedModifier[]> = {};

  const parsed = new Map<string, FormulaNode>();
  for (const [path, src] of Object.entries(derived)) {
    try {
      parsed.set(path, parseFormula(src));
    } catch (err) {
      errors[path] = (err as Error).message;
    }
  }
  // Modificadores só valem para caminhos que existem (guardados ou derivados).
  const mods = new Map<
    string,
    { input: ModifierInput; node: FormulaNode | null; error?: string }[]
  >();
  for (const [path, list] of Object.entries(modifiers)) {
    if (!Object.hasOwn(values, path) && !Object.hasOwn(derived, path)) continue;
    if (list.length === 0) continue;
    mods.set(
      path,
      list.map((input) => {
        try {
          return { input, node: parseFormula(input.value) };
        } catch (err) {
          return { input, node: null, error: (err as Error).message };
        }
      }),
    );
  }
  const isNode = (p: string) => Object.hasOwn(derived, p) || mods.has(p);
  const depsOf = (path: string): string[] => {
    const out = new Set<string>();
    const node = parsed.get(path);
    if (node) formulaDependencies(node).forEach((d) => out.add(d));
    for (const m of mods.get(path) ?? []) {
      if (!m.node) continue;
      for (const d of formulaDependencies(m.node)) {
        if (!m.input.constants || !Object.hasOwn(m.input.constants, d)) out.add(d);
      }
    }
    return [...out];
  };
  const read = (p: string) => (Object.hasOwn(values, p) ? values[p] : undefined);

  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (path: string): void => {
    if (state.get(path) === 'done') return;
    if (state.get(path) === 'visiting') {
      errors[path] = mods.has(path) ? 'Ciclo entre modificadores' : 'Ciclo entre campos derivados';
      return;
    }
    state.set(path, 'visiting');
    const deps = depsOf(path);
    for (const dep of deps) if (isNode(dep)) visit(dep);
    const brokenDep = deps.find((d) => d !== path && Object.hasOwn(errors, d));
    if (errors[path] === undefined) {
      if (brokenDep) errors[path] = `Depende de '${brokenDep}', que tem erro`;
      else {
        try {
          const node = parsed.get(path);
          let v = node ? evaluateFormula(node, read) : values[path]!;
          const list = mods.get(path);
          if (list) {
            baseOut[path] = v;
            v = applyModifiers(v, list, read, (a) => (applied[path] ??= []).push(a));
          }
          values[path] = v;
        } catch (err) {
          errors[path] = (err as Error).message;
          delete values[path];
        }
      }
    }
    if (errors[path] !== undefined) delete values[path];
    state.set(path, 'done');
  };
  for (const path of new Set([...Object.keys(derived), ...mods.keys()])) visit(path);
  return { values, errors, base: baseOut, applied };
}

function applyModifiers(
  base: number,
  list: readonly { input: ModifierInput; node: FormulaNode | null; error?: string }[],
  read: Resolver,
  report: (a: AppliedModifier) => void,
): number {
  const evaluated = list.map(({ input, node, error }) => {
    if (!node) throw new FormulaError(`Modificador de '${input.source}': ${error}`);
    const consts = input.constants;
    const value = evaluateFormula(node, (p) =>
      consts && Object.hasOwn(consts, p) ? consts[p] : read(p),
    );
    return { input, value };
  });
  // set: maior prioridade, depois maior valor; o resto ignora os sets perdedores.
  let v = base;
  const sets = evaluated.filter((e) => e.input.op === 'set');
  if (sets.length > 0) {
    const win = sets.reduce((a, b) =>
      (b.input.priority ?? 0) > (a.input.priority ?? 0) ||
      ((b.input.priority ?? 0) === (a.input.priority ?? 0) && b.value > a.value)
        ? b
        : a,
    );
    v = win.value;
    report({ source: win.input.source, op: 'set', value: win.value });
  }
  for (const e of evaluated) {
    if (e.input.op !== 'add') continue;
    v += e.value;
    report({ source: e.input.source, op: 'add', value: e.value });
  }
  for (const e of evaluated) {
    if (e.input.op === 'atLeast' && v < e.value) {
      v = e.value;
      report({ source: e.input.source, op: 'atLeast', value: e.value });
    } else if (e.input.op === 'atMost' && v > e.value) {
      v = e.value;
      report({ source: e.input.source, op: 'atMost', value: e.value });
    }
  }
  return v;
}
