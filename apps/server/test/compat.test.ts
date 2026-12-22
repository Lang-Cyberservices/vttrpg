/**
 * Teste de compatibilidade contínuo (M8): todo sistema, módulo e pacote que
 * vem com o repositório (e os exemplos do catálogo) precisa passar no mesmo
 * `check` que a CLI e o catálogo usam, contra o núcleo atual.
 */
import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MANIFEST_FILES } from '@vttrpg/shared';
import { checkPackage } from '../src/packages/check.js';
import { readPackageDir } from '../src/packages/format.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const FOLDERS = ['systems', 'modules', 'packs', 'catalog/packages'];

const packages = FOLDERS.flatMap((folder) => {
  const base = join(ROOT, folder);
  if (!existsSync(base)) return [];
  return readdirSync(base, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => join(base, e.name))
    .filter((dir) => Object.values(MANIFEST_FILES).some((m) => existsSync(join(dir, m))))
    .map((dir) => [dir.slice(ROOT.length), dir] as const);
});

describe('compatibilidade dos pacotes do repositório', () => {
  it('encontra pacotes para verificar', () => {
    expect(packages.length).toBeGreaterThanOrEqual(7);
  });

  it.each(packages)('%s', async (_name, dir) => {
    const report = await checkPackage(await readPackageDir(dir));
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
  });
});
