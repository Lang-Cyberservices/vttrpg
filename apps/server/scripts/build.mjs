// Empacota o servidor num único arquivo. Pacotes do monorepo (@vttrpg/*) são
// embutidos; dependências de terceiros ficam externas (vêm do node_modules).
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const external = Object.keys(pkg.dependencies ?? {}).filter((d) => !d.startsWith('@vttrpg/'));

await build({
  // A CLI fica na raiz de dist/, na mesma profundidade de index.js: os caminhos
  // dos pacotes embutidos (src/paths.ts) são relativos ao arquivo.
  entryPoints: {
    index: 'src/index.ts',
    'db/migrate': 'src/db/migrate.ts',
    'db/admin': 'src/db/admin.ts',
    vttrpg: 'src/cli/vttrpg.ts',
  },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: true,
  external: [...external, 'pino-pretty'],
  logLevel: 'info',
});
