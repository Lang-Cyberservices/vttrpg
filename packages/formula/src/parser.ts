/**
 * Parser de fórmulas (Pratt). Não usa eval nem Function: só aritmética,
 * comparações, lógica, ternário, referências a atributos e funções de uma
 * lista fechada (RN-023).
 *
 *   floor((abilities.str.value - 10) / 2)
 *   level >= 5 ? 3 : 2
 *   max(1, hp.max - hp.value)
 */

export type FormulaNode =
  | { type: 'number'; value: number }
  | { type: 'ref'; path: string }
  | { type: 'unary'; op: '-' | '+' | '!'; operand: FormulaNode }
  | { type: 'binary'; op: BinaryOp; left: FormulaNode; right: FormulaNode }
  | { type: 'ternary'; cond: FormulaNode; then: FormulaNode; else: FormulaNode }
  | { type: 'call'; fn: string; args: FormulaNode[] };

export type BinaryOp =
  '+' | '-' | '*' | '/' | '%' | '^' | '<' | '<=' | '>' | '>=' | '==' | '!=' | '&&' | '||';

export class FormulaError extends Error {
  constructor(
    message: string,
    public readonly position?: number,
  ) {
    super(position === undefined ? message : `${message} (posição ${position})`);
    this.name = 'FormulaError';
  }
}

export const MAX_FORMULA_LENGTH = 1000;
export const MAX_FORMULA_DEPTH = 64;

type Token =
  | { kind: 'num'; value: number; pos: number }
  | { kind: 'id'; value: string; pos: number }
  | { kind: 'op'; value: string; pos: number }
  | { kind: 'eof'; pos: number };

const OPERATORS = [
  '<=',
  '>=',
  '==',
  '!=',
  '&&',
  '||',
  '+',
  '-',
  '*',
  '/',
  '%',
  '^',
  '<',
  '>',
  '!',
  '?',
  ':',
  '(',
  ')',
  ',',
];

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      const m = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(src.slice(i));
      if (!m) throw new FormulaError(`Número inválido`, i);
      tokens.push({ kind: 'num', value: Number(m[0]), pos: i });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_@]/.test(ch)) {
      // Identificadores com caminho: abilities.str.value, @level
      const m = /^@?[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/.exec(src.slice(i));
      if (!m) throw new FormulaError(`Identificador inválido`, i);
      tokens.push({ kind: 'id', value: m[0].replace(/^@/, ''), pos: i });
      i += m[0].length;
      continue;
    }
    const op = OPERATORS.find((o) => src.startsWith(o, i));
    if (!op) throw new FormulaError(`Caractere inesperado '${ch}'`, i);
    tokens.push({ kind: 'op', value: op, pos: i });
    i += op.length;
  }
  tokens.push({ kind: 'eof', pos: src.length });
  return tokens;
}

// Precedência (maior = liga mais forte)
const BINARY_PRECEDENCE: Record<string, number> = {
  '||': 1,
  '&&': 2,
  '==': 3,
  '!=': 3,
  '<': 4,
  '<=': 4,
  '>': 4,
  '>=': 4,
  '+': 5,
  '-': 5,
  '*': 6,
  '/': 6,
  '%': 6,
  '^': 8, // associativo à direita
};
const TERNARY_PRECEDENCE = 0;
const UNARY_PRECEDENCE = 7;

export function parseFormula(src: string): FormulaNode {
  if (src.length > MAX_FORMULA_LENGTH) {
    throw new FormulaError(`Fórmula maior que ${MAX_FORMULA_LENGTH} caracteres`);
  }
  const tokens = tokenize(src);
  let i = 0;
  let depth = 0;

  const peek = (): Token => tokens[i]!;
  const next = (): Token => tokens[i++]!;
  const isOp = (t: Token, v: string): boolean => t.kind === 'op' && t.value === v;
  const expectOp = (v: string): void => {
    const t = next();
    if (!isOp(t, v)) throw new FormulaError(`Esperado '${v}'`, t.pos);
  };

  const parseExpr = (minPrec: number): FormulaNode => {
    if (++depth > MAX_FORMULA_DEPTH) throw new FormulaError('Fórmula aninhada demais');
    let left = parsePrefix();

    for (;;) {
      const t = peek();
      if (t.kind !== 'op') break;

      if (t.value === '?' && minPrec <= TERNARY_PRECEDENCE) {
        next();
        const thenNode = parseExpr(TERNARY_PRECEDENCE);
        expectOp(':');
        const elseNode = parseExpr(TERNARY_PRECEDENCE);
        left = { type: 'ternary', cond: left, then: thenNode, else: elseNode };
        continue;
      }

      const prec = BINARY_PRECEDENCE[t.value];
      if (prec === undefined || prec < minPrec) break;
      next();
      const rightAssoc = t.value === '^';
      const right = parseExpr(rightAssoc ? prec : prec + 1);
      left = { type: 'binary', op: t.value as BinaryOp, left, right };
    }
    depth--;
    return left;
  };

  const parsePrefix = (): FormulaNode => {
    const t = next();
    if (t.kind === 'num') return { type: 'number', value: t.value };
    if (t.kind === 'id') {
      if (t.value === 'true') return { type: 'number', value: 1 };
      if (t.value === 'false') return { type: 'number', value: 0 };
      if (isOp(peek(), '(')) {
        next();
        const args: FormulaNode[] = [];
        if (!isOp(peek(), ')')) {
          for (;;) {
            args.push(parseExpr(TERNARY_PRECEDENCE));
            if (isOp(peek(), ',')) {
              next();
              continue;
            }
            break;
          }
        }
        expectOp(')');
        return { type: 'call', fn: t.value, args };
      }
      return { type: 'ref', path: t.value };
    }
    if (t.kind === 'op') {
      if (t.value === '(') {
        const inner = parseExpr(TERNARY_PRECEDENCE);
        expectOp(')');
        return inner;
      }
      if (t.value === '-' || t.value === '+' || t.value === '!') {
        return { type: 'unary', op: t.value, operand: parseExpr(UNARY_PRECEDENCE) };
      }
      throw new FormulaError(`Operador inesperado '${t.value}'`, t.pos);
    }
    throw new FormulaError('Fórmula incompleta', t.pos);
  };

  const node = parseExpr(TERNARY_PRECEDENCE);
  const end = peek();
  if (end.kind !== 'eof') {
    throw new FormulaError(`Símbolo inesperado`, end.pos);
  }
  return node;
}
