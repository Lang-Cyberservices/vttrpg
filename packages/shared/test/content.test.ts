import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  extractLinks,
  parseSourceId,
  PackManifestSchema,
  SessionInfoSchema,
} from '../src/index.js';

describe('diário e compêndios', () => {
  it('extrai links vtt: sem repetir (RN-092)', () => {
    const text =
      'O [Goblin](vtt:actor/12) e o [outro](vtt:actor/12) na [mina](vtt:scene/3), ' +
      'ver [nota](vtt:doc/7) e [token](vtt:token/9). [site](https://x.y) [ruim](vtt:carro/1)';
    expect(extractLinks(text)).toEqual([
      { type: 'actor', id: 12 },
      { type: 'scene', id: 3 },
      { type: 'doc', id: 7 },
      { type: 'token', id: 9 },
    ]);
  });

  it('JSON canônico ordena chaves em qualquer nível', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}',
    );
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
  });

  it('reconhece fontes de compêndio', () => {
    expect(parseSourceId('pack:srd5-basico')).toEqual({ kind: 'pack', id: 'srd5-basico' });
    expect(parseSourceId('compendium:12')).toEqual({ kind: 'compendium', id: 12 });
    expect(parseSourceId('compendium:abc')).toBeNull();
    expect(parseSourceId('file:/etc/passwd')).toBeNull();
  });

  it('sessão aceita só data AAAA-MM-DD (RN-094)', () => {
    expect(SessionInfoSchema.parse({})).toMatchObject({ date: '', participants: [] });
    expect(SessionInfoSchema.safeParse({ date: '2026-12-21' }).success).toBe(true);
    expect(SessionInfoSchema.safeParse({ date: '21/12/2026' }).success).toBe(false);
  });

  it('manifesto de pacote recusa chaves repetidas', () => {
    const base = {
      id: 'x-pack',
      name: 'X',
      version: '1.0.0',
      minPlatformVersion: '0.6.0',
      license: 'CC0-1.0',
      authors: ['A'],
    };
    expect(PackManifestSchema.safeParse(base).success).toBe(true);
    const dup = PackManifestSchema.safeParse({
      ...base,
      entries: [{ key: 'a' }, { key: 'a' }],
    });
    expect(dup.success).toBe(false);
  });
});
