import anunciar from '../../../modules/anunciar-turno/module.json' with { type: 'json' };
import criticos from '../../../modules/painel-criticos/module.json' with { type: 'json' };
import tabelas from '../../../modules/tabelas-exemplo/module.json' with { type: 'json' };
import { describe, expect, it } from 'vitest';
import {
  API_VERSION,
  CAPABILITIES,
  CreateMacroSchema,
  ModuleManifestSchema,
  PUBLIC_API,
  PUBLIC_API_NAMES,
  UpdateMacroSchema,
  hostAllowed,
  isApiCompatible,
  normalizeModuleSettings,
  scopeAllows,
} from '../src/index.js';

const base = {
  id: 'meu-modulo',
  name: { 'pt-BR': 'Meu módulo' },
  version: '1.0.0',
  apiVersion: '^1.0.0',
  minPlatformVersion: '0.7.0',
  license: 'MIT',
  authors: ['eu'],
  kinds: ['gm-tool'],
};
const issues = (m: object) => {
  const r = ModuleManifestSchema.safeParse(m);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe('manifesto de módulo', () => {
  it('os exemplos incluídos são válidos', () => {
    for (const m of [anunciar, criticos, tabelas]) expect(issues(m), m.id).toEqual([]);
  });

  it('net precisa de hosts; outras capacidades não têm hosts', () => {
    const reason = { 'pt-BR': 'x' };
    expect(issues({ ...base, capabilities: [{ id: 'net', reason }] })).toContain(
      "A capacidade 'net' precisa listar os hosts",
    );
    expect(
      issues({ ...base, capabilities: [{ id: 'store', reason, hosts: ['a.com'] }] }),
    ).toContain("Só a capacidade 'net' tem hosts");
    expect(
      issues({
        ...base,
        capabilities: [
          { id: 'store', reason },
          { id: 'store', reason },
        ],
      }),
    ).toContain('Capacidade repetida');
    expect(issues({ ...base, capabilities: [{ id: 'root', reason }] }).length).toBeGreaterThan(0);
  });

  it('caminhos de arquivo ficam dentro do módulo', () => {
    expect(issues({ ...base, server: '../fora.js' }).length).toBeGreaterThan(0);
    expect(issues({ ...base, server: 'server.ts' }).length).toBeGreaterThan(0);
    expect(
      issues({
        ...base,
        panels: [{ id: 'p', label: { 'pt-BR': 'P' }, icon: 'x', entry: 'ui/p.js' }],
      }).length,
    ).toBeGreaterThan(0);
  });

  it('não depende de si mesmo', () => {
    expect(issues({ ...base, dependencies: [{ id: 'meu-modulo', version: '^1.0.0' }] })).toContain(
      'Depende de si mesmo',
    );
  });

  it('compatibilidade da API pela faixa', () => {
    expect(API_VERSION).toBe('1.0.0');
    expect(isApiCompatible('^1.0.0')).toBe(true);
    expect(isApiCompatible('^2.0.0')).toBe(false);
  });
});

describe('catálogo da API pública', () => {
  it('cada nome exige uma capacidade conhecida e um escopo', () => {
    for (const name of PUBLIC_API_NAMES) {
      expect(CAPABILITIES).toContain(PUBLIC_API[name].capability);
      expect(['read', 'write', 'chat']).toContain(PUBLIC_API[name].scope);
    }
    expect(scopeAllows(['read'], 'actors.list')).toBe(true);
    expect(scopeAllows(['read'], 'chat.send')).toBe(false);
  });

  it('hosts: curinga só cobre subdomínios', () => {
    expect(hostAllowed('discord.com', ['discord.com'])).toBe(true);
    expect(hostAllowed('api.discord.com', ['*.discord.com'])).toBe(true);
    expect(hostAllowed('discord.com', ['*.discord.com'])).toBe(false);
    expect(hostAllowed('evildiscord.com', ['*.discord.com'])).toBe(false);
  });

  it('configurações normalizadas pelos tipos declarados', () => {
    const defs = [
      { key: 'n', type: 'number', label: { 'pt-BR': 'n' }, default: 3 },
      { key: 'u', type: 'url', label: { 'pt-BR': 'u' } },
      { key: 'b', type: 'boolean', label: { 'pt-BR': 'b' } },
    ] as const;
    expect(normalizeModuleSettings(defs, { b: true, extra: 'x' })).toEqual({ n: 3, b: true });
    expect(() => normalizeModuleSettings(defs, { u: 'http://x.com' })).toThrow(/https/);
    expect(() => normalizeModuleSettings(defs, { n: 'abc' })).toThrow(/número/);
  });
});

describe('macros', () => {
  it('passos exigem ao menos um passo; script exige texto', () => {
    expect(CreateMacroSchema.safeParse({ name: 'x', kind: 'steps', steps: [] }).success).toBe(
      false,
    );
    expect(CreateMacroSchema.safeParse({ name: 'x', kind: 'script', script: ' ' }).success).toBe(
      false,
    );
    expect(
      CreateMacroSchema.safeParse({
        name: 'x',
        kind: 'steps',
        steps: [
          { type: 'damage', amount: '2d6' },
          { type: 'consume', item: 'Flecha' },
        ],
      }).success,
    ).toBe(true);
    expect(
      CreateMacroSchema.safeParse({
        name: 'x',
        kind: 'steps',
        steps: [{ type: 'exec', cmd: 'rm' }],
      }).success,
    ).toBe(false);
  });

  it('o patch de edição não reaplica os padrões da criação', () => {
    const r = UpdateMacroSchema.parse({ id: 1, version: 1, patch: { name: 'novo' } });
    expect(r.patch).toEqual({ name: 'novo' });
  });
});
