import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { CatalogIndexSchema, isSafePackagePath } from '@vttrpg/shared';
import { buildIndex } from '../src/cli/vttrpg.js';
import { resolvePackageUrl } from '../src/packages/catalog.js';
import { checkPackage } from '../src/packages/check.js';
import {
  detectPackage,
  readPackageZip,
  sha256,
  zipPackage,
  type PackageFiles,
} from '../src/packages/format.js';
import { entryKey, systemRange } from '../src/packages/pack-export.js';

const zip = (files: Record<string, string>) =>
  Buffer.from(
    zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, Buffer.from(v)]))),
  );
const files = (o: Record<string, string | object>): PackageFiles =>
  new Map(
    Object.entries(o).map(([k, v]) => [
      k,
      Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)),
    ]),
  );

function moduleManifest(extra: Record<string, unknown> = {}) {
  return {
    id: 'mod-teste',
    name: 'Teste',
    version: '1.0.0',
    apiVersion: '^1.0.0',
    minPlatformVersion: '0.7.0',
    license: 'MIT',
    authors: ['teste'],
    kinds: ['gm-tool'],
    capabilities: [{ id: 'chat:write', reason: 'teste' }],
    server: 'server.js',
    ...extra,
  };
}

describe('formato de pacote', () => {
  it('aceita só caminhos simples com extensão permitida', () => {
    expect(isSafePackagePath('module.json')).toBe(true);
    expect(isSafePackagePath('ui/painel.html')).toBe(true);
    expect(isSafePackagePath('images/goblin.png')).toBe(true);
    expect(isSafePackagePath('../fora.json')).toBe(false);
    expect(isSafePackagePath('/abs.json')).toBe(false);
    expect(isSafePackagePath('a\\b.json')).toBe(false);
    expect(isSafePackagePath('.env')).toBe(false);
    expect(isSafePackagePath('ui/.oculto.js')).toBe(false);
    expect(isSafePackagePath('programa.exe')).toBe(false);
    expect(isSafePackagePath('semextensao')).toBe(false);
  });

  it('recusa nomes perigosos e ignora lixo de sistema', async () => {
    await expect(readPackageZip(zip({ 'module.json': '{}', '../x.json': '{}' }))).rejects.toThrow(
      /não permitido/,
    );
    await expect(readPackageZip(zip({ 'module.json': '{}', 'run.sh': 'x' }))).rejects.toThrow(
      /não permitido/,
    );
    const ok = await readPackageZip(
      zip({ 'module.json': '{}', '__MACOSX/._module.json': 'x', '.DS_Store': 'x' }),
    );
    expect([...ok.keys()]).toEqual(['module.json']);
  });

  it('aceita o pacote dentro de uma única pasta', async () => {
    const f = await readPackageZip(
      zip({ 'Meu Modulo/module.json': '{"id":"meu"}', 'Meu Modulo/server.js': '' }),
    );
    expect([...f.keys()].sort()).toEqual(['module.json', 'server.js']);
    expect(detectPackage(f)).toEqual({ kind: 'module', id: 'meu', manifest: 'module.json' });
  });

  it('exige exatamente um manifesto com id válido', () => {
    expect(detectPackage(files({ 'x.json': {} }))).toHaveProperty('error');
    expect(detectPackage(files({ 'module.json': {}, 'pack.json': {} }))).toMatchObject({
      error: expect.stringMatching(/Mais de um/),
    });
    expect(detectPackage(files({ 'pack.json': { id: 'X!' } }))).toHaveProperty('error');
  });

  it('zip determinístico: mesma entrada, mesmos bytes', () => {
    const a = new Map([
      ['b.json', Buffer.from('{}')],
      ['a.json', Buffer.from('[]')],
    ]);
    const b = new Map([
      ['a.json', Buffer.from('[]')],
      ['b.json', Buffer.from('{}')],
    ]);
    expect(sha256(zipPackage(a))).toBe(sha256(zipPackage(b)));
  });
});

describe('catálogo', () => {
  it('resolve o zip relativo ao índice e não sai da pasta', () => {
    const idx = 'file:///srv/catalogo/index.json';
    expect(resolvePackageUrl(idx, 'mod-1.0.0.zip')).toBe('file:///srv/catalogo/mod-1.0.0.zip');
    expect(() => resolvePackageUrl(idx, '../segredo.zip')).toThrow(/pasta do catálogo/);
    expect(() => resolvePackageUrl(idx, 'https://x.com/a.zip')).toThrow();
    const web = 'https://cat.example.com/v1/index.json';
    expect(resolvePackageUrl(web, 'a.zip')).toBe('https://cat.example.com/v1/a.zip');
    expect(() => resolvePackageUrl(web, 'http://cat.example.com/a.zip')).toThrow(/https/);
  });

  it('junta entradas em um índice e recusa sha256 divergente', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vttrpg-entries-'));
    const entry = (version: string, sha: string) => ({
      kind: 'module',
      id: 'mod-teste',
      name: 'Teste',
      authors: ['a'],
      license: 'MIT',
      versions: [
        {
          version,
          url: `mod-teste-${version}.zip`,
          sha256: sha,
          size: 10,
          minPlatformVersion: '0.7.0',
        },
      ],
    });
    await writeFile(join(dir, 'a.json'), JSON.stringify(entry('1.0.0', 'a'.repeat(64))));
    await writeFile(join(dir, 'b.json'), JSON.stringify(entry('1.1.0', 'b'.repeat(64))));
    const index = await buildIndex(
      [join(dir, 'a.json'), join(dir, 'b.json')],
      'Teste',
      new Date(0).toISOString(),
    );
    expect(CatalogIndexSchema.parse(index).packages[0]!.versions.map((v) => v.version)).toEqual([
      '1.1.0',
      '1.0.0',
    ]);
    await writeFile(join(dir, 'c.json'), JSON.stringify(entry('1.0.0', 'c'.repeat(64))));
    await expect(
      buildIndex([join(dir, 'a.json'), join(dir, 'c.json')], 'Teste', new Date(0).toISOString()),
    ).rejects.toThrow(/sha256 diferentes/);
    expect(pathToFileURL(dir).protocol).toBe('file:');
  });
});

describe('teste de compatibilidade (check)', () => {
  it('aprova um módulo correto', async () => {
    const r = await checkPackage(
      files({
        'module.json': moduleManifest(),
        'server.js': `vtt.on('combat.turn', async (e) => { await vtt.api('chat.send', { text: e.name }); });`,
      }),
    );
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.capabilities).toEqual(['chat:write']);
  });

  it('recusa núcleo futuro', async () => {
    const r = await checkPackage(
      files({ 'module.json': moduleManifest({ minPlatformVersion: '0.99.0' }), 'server.js': '' }),
    );
    expect(r.ok).toBe(false);
    expect(r.status).toBe('incompatible');
  });

  it('pega chamada fora das capacidades declaradas', async () => {
    const r = await checkPackage(
      files({
        'module.json': moduleManifest(),
        'server.js': `vtt.on('chat.message', async () => { await vtt.api('actors.update', { id: 1 }); });`,
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/actors:write/);
  });

  it('pega laço infinito no código de servidor', async () => {
    const r = await checkPackage(
      files({
        'module.json': moduleManifest(),
        'server.js': `vtt.on('combat.started', () => { for (;;) {} });`,
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/combat\.started/);
  });

  it('código que estranha os dados de exemplo é só aviso', async () => {
    const r = await checkPackage(
      files({
        'module.json': moduleManifest(),
        'server.js': `vtt.on('roll.made', async () => { const a = await vtt.api('chat.send', { text: 'x' }); a.foo.bar(); });`,
      }),
    );
    expect(r.ok).toBe(true);
    expect(r.warnings.join(' ')).toMatch(/roll\.made/);
  });

  it('entrada inválida reprova o pacote de conteúdo', async () => {
    const r = await checkPackage(
      files({
        'pack.json': {
          id: 'pacote-ruim',
          name: 'Ruim',
          version: '1.0.0',
          minPlatformVersion: '0.6.0',
          license: 'CC0-1.0',
          authors: ['a'],
          system: { id: 'srd5', version: '>=0.1.0 <1.0.0' },
          entries: [{ key: 'x', name: 'X', kind: 'actor', type: 'nao_existe' }],
        },
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/Entrada 'x'/);
  });
});

describe('compêndio como pacote', () => {
  it('chave estável e faixa de sistema', () => {
    expect(entryKey('Goblin Ágil', 12)).toBe('goblin-agil-12');
    expect(entryKey('???', 3)).toBe('entrada-3');
    expect(systemRange('0.1.4')).toBe('>=0.1.4 <1.0.0');
    expect(systemRange('2.3.0')).toBe('>=2.3.0 <3.0.0');
  });
});
