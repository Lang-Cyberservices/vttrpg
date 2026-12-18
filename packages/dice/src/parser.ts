/**
 * Parser de expressões de dados.
 *
 * Gramática (sem diferenciar maiúsculas de minúsculas):
 *   expr     := term (('+' | '-') term)*
 *   term     := unary (('*' | '/') unary)*
 *   unary    := '-' unary | primary
 *   primary  := NUMBER | dice | '(' expr ')'
 *   dice     := NUMBER? 'd' (NUMBER | '%') modifier*
 *   modifier := ('kh' | 'kl' | 'dh' | 'dl') NUMBER?   // manter/descartar maiores/menores
 *             | 'k' NUMBER?                            // atalho para kh
 *             | '!'                                    // explode no valor máximo
 *             | 'r' NUMBER?                            // rerrola uma vez se <= N (padrão 1)
 *
 * Exemplos: 1d20, 2d6, 1d20+5, 4d6kh3, 2d8+3, 2d20kl1, 3d6!, d%, (1d4+1)*2
 */

export type DiceModifier =
  | { kind: 'keepHighest'; count: number }
  | { kind: 'keepLowest'; count: number }
  | { kind: 'dropHighest'; count: number }
  | { kind: 'dropLowest'; count: number }
  | { kind: 'explode' }
  | { kind: 'reroll'; threshold: number };

export type DiceNode =
  | { type: 'number'; value: number }
  | { type: 'dice'; count: number; sides: number; modifiers: DiceModifier[]; notation: string }
  | { type: 'binary'; op: '+' | '-' | '*' | '/'; left: DiceNode; right: DiceNode }
  | { type: 'negate'; operand: DiceNode }
  | { type: 'group'; inner: DiceNode };

export class DiceSyntaxError extends Error {
  constructor(
    message: string,
    public readonly position: number,
  ) {
    super(`${message} (posição ${position})`);
    this.name = 'DiceSyntaxError';
  }
}

export interface DiceLimits {
  /** Máximo de dados em um único termo (ex.: 100d6). */
  maxDice: number;
  /** Máximo de faces por dado. */
  maxSides: number;
  /** Tamanho máximo da expressão em caracteres. */
  maxLength: number;
}

export const DEFAULT_LIMITS: DiceLimits = { maxDice: 1000, maxSides: 10_000, maxLength: 500 };

export function parseDice(input: string, limits: DiceLimits = DEFAULT_LIMITS): DiceNode {
  if (input.length > limits.maxLength) {
    throw new DiceSyntaxError(`Expressão maior que ${limits.maxLength} caracteres`, 0);
  }
  const parser = new Parser(input.toLowerCase(), limits);
  const node = parser.parseExpression();
  parser.skipSpaces();
  if (!parser.atEnd()) {
    throw new DiceSyntaxError(`Caractere inesperado '${parser.peek()}'`, parser.pos);
  }
  return node;
}

class Parser {
  pos = 0;

  constructor(
    private readonly src: string,
    private readonly limits: DiceLimits,
  ) {}

  atEnd(): boolean {
    return this.pos >= this.src.length;
  }

  peek(offset = 0): string {
    return this.src[this.pos + offset] ?? '';
  }

  skipSpaces(): void {
    while (!this.atEnd() && /\s/.test(this.peek())) this.pos++;
  }

  parseExpression(): DiceNode {
    let left = this.parseTerm();
    for (;;) {
      this.skipSpaces();
      const ch = this.peek();
      if (ch !== '+' && ch !== '-') return left;
      this.pos++;
      const right = this.parseTerm();
      left = { type: 'binary', op: ch, left, right };
    }
  }

  private parseTerm(): DiceNode {
    let left = this.parseUnary();
    for (;;) {
      this.skipSpaces();
      const ch = this.peek();
      if (ch !== '*' && ch !== '/') return left;
      this.pos++;
      const right = this.parseUnary();
      left = { type: 'binary', op: ch, left, right };
    }
  }

  private parseUnary(): DiceNode {
    this.skipSpaces();
    if (this.peek() === '-') {
      this.pos++;
      return { type: 'negate', operand: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): DiceNode {
    this.skipSpaces();
    const start = this.pos;
    const ch = this.peek();

    if (ch === '(') {
      this.pos++;
      const inner = this.parseExpression();
      this.skipSpaces();
      if (this.peek() !== ')') throw new DiceSyntaxError("Esperado ')'", this.pos);
      this.pos++;
      return { type: 'group', inner };
    }

    if (ch === 'd') return this.parseDice(start, 1);

    if (isDigit(ch)) {
      const value = this.readInt();
      if (this.peek() === 'd') return this.parseDice(start, value);
      return { type: 'number', value };
    }

    if (this.atEnd()) throw new DiceSyntaxError('Expressão incompleta', this.pos);
    throw new DiceSyntaxError(`Caractere inesperado '${ch}'`, this.pos);
  }

  private parseDice(start: number, count: number): DiceNode {
    this.pos++; // consome 'd'
    let sides: number;
    if (this.peek() === '%') {
      this.pos++;
      sides = 100;
    } else if (isDigit(this.peek())) {
      sides = this.readInt();
    } else {
      throw new DiceSyntaxError("Esperado número de faces após 'd'", this.pos);
    }

    if (count < 1) throw new DiceSyntaxError('Quantidade de dados deve ser >= 1', start);
    if (count > this.limits.maxDice) {
      throw new DiceSyntaxError(`No máximo ${this.limits.maxDice} dados por termo`, start);
    }
    if (sides < 1) throw new DiceSyntaxError('Dado precisa ter ao menos 1 face', start);
    if (sides > this.limits.maxSides) {
      throw new DiceSyntaxError(`No máximo ${this.limits.maxSides} faces`, start);
    }

    const modifiers = this.parseModifiers(count, sides);
    return {
      type: 'dice',
      count,
      sides,
      modifiers,
      notation: this.src.slice(start, this.pos),
    };
  }

  private parseModifiers(count: number, sides: number): DiceModifier[] {
    const mods: DiceModifier[] = [];
    let hasKeepDrop = false;
    for (;;) {
      const at = this.pos;
      const two = this.src.slice(this.pos, this.pos + 2);
      let mod: DiceModifier | null = null;

      if (two === 'kh' || two === 'kl' || two === 'dh' || two === 'dl') {
        this.pos += 2;
        const n = isDigit(this.peek()) ? this.readInt() : 1;
        mod = {
          kh: { kind: 'keepHighest', count: n },
          kl: { kind: 'keepLowest', count: n },
          dh: { kind: 'dropHighest', count: n },
          dl: { kind: 'dropLowest', count: n },
        }[two] as DiceModifier;
      } else if (this.peek() === 'k') {
        this.pos++;
        const n = isDigit(this.peek()) ? this.readInt() : 1;
        mod = { kind: 'keepHighest', count: n };
      } else if (this.peek() === '!') {
        this.pos++;
        if (sides < 2) throw new DiceSyntaxError('Não é possível explodir um d1', at);
        mod = { kind: 'explode' };
      } else if (this.peek() === 'r') {
        this.pos++;
        const n = isDigit(this.peek()) ? this.readInt() : 1;
        if (n >= sides) throw new DiceSyntaxError('Rerrolagem cobriria todas as faces', at);
        mod = { kind: 'reroll', threshold: n };
      }

      if (!mod) return mods;

      if ('count' in mod) {
        if (hasKeepDrop) throw new DiceSyntaxError('Apenas um modificador de manter/descartar', at);
        hasKeepDrop = true;
        if (mod.count < 0 || mod.count > count) {
          throw new DiceSyntaxError(`Quantidade inválida para ${count} dado(s)`, at);
        }
      }
      mods.push(mod);
    }
  }

  private readInt(): number {
    const start = this.pos;
    while (isDigit(this.peek())) this.pos++;
    const value = Number(this.src.slice(start, this.pos));
    if (!Number.isSafeInteger(value)) throw new DiceSyntaxError('Número grande demais', start);
    return value;
  }
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}
