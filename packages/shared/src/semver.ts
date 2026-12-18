/**
 * Versionamento semântico mínimo (RN-025), sem dependências, para servidor e
 * cliente. Aceita versões `x.y.z` (sem pré-release) e faixas com
 * comparadores separados por espaço: `>=0.3.0 <1.0.0`, `^0.3.0`, `~1.2.0`,
 * `1.2.3`, `*`.
 */

export type Version = readonly [number, number, number];

const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function parseVersion(v: string): Version | null {
  const m = VERSION_RE.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function isValidVersion(v: string): boolean {
  return parseVersion(v) !== null;
}

export function compareVersions(a: string | Version, b: string | Version): -1 | 0 | 1 {
  const x = typeof a === 'string' ? parseVersion(a) : a;
  const y = typeof b === 'string' ? parseVersion(b) : b;
  if (!x || !y) throw new Error(`Versão inválida: ${String(x ? b : a)}`);
  for (let i = 0; i < 3; i++) {
    if (x[i]! < y[i]!) return -1;
    if (x[i]! > y[i]!) return 1;
  }
  return 0;
}

type Comparator = { op: '>=' | '>' | '<=' | '<' | '='; v: Version };

function expand(token: string): Comparator[] | null {
  if (token === '*' || token === 'x') return [];
  const m = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(token);
  if (!m) return null;
  const v = parseVersion(m[2]!);
  if (!v) return null;
  const [maj, min, pat] = v;
  switch (m[1]) {
    case '^': {
      // ^1.2.3 -> <2.0.0; ^0.2.3 -> <0.3.0; ^0.0.3 -> <0.0.4
      const upper: Version =
        maj > 0 ? [maj + 1, 0, 0] : min > 0 ? [0, min + 1, 0] : [0, 0, pat + 1];
      return [
        { op: '>=', v },
        { op: '<', v: upper },
      ];
    }
    case '~':
      return [
        { op: '>=', v },
        { op: '<', v: [maj, min + 1, 0] },
      ];
    case undefined:
    case '=':
      return [{ op: '=', v }];
    default:
      return [{ op: m[1] as Comparator['op'], v }];
  }
}

/** A faixa é válida? */
export function isValidRange(range: string): boolean {
  const tokens = range.trim().split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => expand(t) !== null);
}

/** A versão satisfaz todos os comparadores da faixa? Faixa inválida = false. */
export function satisfies(version: string, range: string): boolean {
  const v = parseVersion(version);
  if (!v) return false;
  const tokens = range.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;
  for (const token of tokens) {
    const comps = expand(token);
    if (!comps) return false;
    for (const c of comps) {
      const cmp = compareVersions(v, c.v);
      const ok =
        c.op === '='
          ? cmp === 0
          : c.op === '>='
            ? cmp >= 0
            : c.op === '>'
              ? cmp > 0
              : c.op === '<='
                ? cmp <= 0
                : cmp < 0;
      if (!ok) return false;
    }
  }
  return true;
}
