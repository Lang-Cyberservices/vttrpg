/**
 * CLI `vttrpg` (M8): verificar, empacotar e publicar sistemas, módulos e
 * pacotes de conteúdo, e montar ou conferir um catálogo.
 *
 *   npm run vttrpg -- check <pasta|zip> [--systems <dir>] [--json] [--no-smoke]
 *   npm run vttrpg -- pack <pasta> [--out <dir>] [--url <base>] [--date <iso>]
 *   npm run vttrpg -- catalog build <pasta-de-entradas> --out <index.json> [--name <nome>]
 *   npm run vttrpg -- catalog check <index.json|https://…> [--systems <dir>]
 */
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  CATALOG_FORMAT,
  CORE_VERSION,
  CatalogIndexSchema,
  CatalogPackageSchema,
  MANIFEST_FILES,
  compareVersions,
  localize,
  type CatalogIndex,
  type CatalogPackage,
  type PackageReportDto,
} from '@vttrpg/shared';
import { fetchIndex, resolvePackageUrl } from '../packages/catalog.js';
import { checkPackage, type CheckOptions } from '../packages/check.js';
import {
  detectPackage,
  readPackageDir,
  readPackageZip,
  sha256,
  zipPackage,
  type PackageFiles,
} from '../packages/format.js';
import { safeDownload } from '../modules/net.js';
import { fileURLToPath } from 'node:url';

/** Caminhos relativos a onde a pessoa rodou o comando (npm troca o cwd do workspace). */
const cwd = process.env.INIT_CWD ?? process.cwd();
const here = (p: string) => resolve(cwd, p);

const HELP = `vttrpg — ferramentas de pacotes (núcleo ${CORE_VERSION})

  check <pasta|zip>                 teste de compatibilidade com este núcleo
      --systems <dir>               pasta extra de sistemas (repita para várias)
      --modules <dir> --packs <dir> pastas extras de módulos e pacotes
      --no-smoke                    não roda o código de servidor no sandbox
      --json                        relatório em JSON
  pack <pasta>                      verifica e gera <id>-<versão>.zip + .entry.json
      --out <dir>                   pasta de saída (padrão: dist)
      --url <base>                  endereço base onde o zip será publicado
      --date <iso>                  data de publicação (padrão: agora)
  catalog build <entradas>          junta as entradas (*.entry.json) num índice
      --out <index.json>            arquivo de saída (obrigatório)
      --name <nome>                 nome do catálogo
  catalog check <index>             baixa cada versão, confere o sha256 e verifica
`;

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      systems: { type: 'string', multiple: true },
      modules: { type: 'string', multiple: true },
      packs: { type: 'string', multiple: true },
      'no-smoke': { type: 'boolean' },
      json: { type: 'boolean' },
      out: { type: 'string' },
      url: { type: 'string' },
      date: { type: 'string' },
      name: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const opts: CheckOptions = {
    systems: values.systems?.map(here),
    modules: values.modules?.map(here),
    packs: values.packs?.map(here),
    smoke: !values['no-smoke'],
  };
  const [cmd, sub, arg] = positionals;
  if (values.help || !cmd) {
    process.stdout.write(HELP);
    return cmd ? 0 : 2;
  }
  if (cmd === 'check' && sub) {
    const report = await checkPackage(await readInput(here(sub)), opts);
    await folderWarning(here(sub), report);
    if (values.json) process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    else printReport(report);
    return report.ok ? 0 : 1;
  }
  if (cmd === 'pack' && sub) {
    return pack(here(sub), here(values.out ?? 'dist'), values.url ?? null, values.date, opts);
  }
  if (cmd === 'catalog' && sub === 'build' && arg) {
    if (!values.out) throw new Error('Informe --out <index.json>');
    return catalogBuild(here(arg), here(values.out), values.name ?? 'Catálogo');
  }
  if (cmd === 'catalog' && sub === 'check' && arg) {
    const url = /^https:\/\//.test(arg) ? arg : pathToFileURL(here(arg)).toString();
    return catalogCheck(url, opts);
  }
  process.stdout.write(HELP);
  return 2;
}

/**
 * Embutida em systems/, modules/ ou packs/, a pasta precisa ter o nome do id
 * (o servidor recusa a diferença). Num zip o nome da pasta não importa.
 */
async function folderWarning(path: string, report: PackageReportDto): Promise<void> {
  const info = await stat(path).catch(() => null);
  if (!info?.isDirectory() || !report.id || basename(path) === report.id) return;
  report.warnings.push(
    `A pasta '${basename(path)}' não tem o nome do id '${report.id}': copiada para systems/, modules/ ou packs/ ela seria recusada (no zip não importa)`,
  );
}

async function readInput(path: string): Promise<PackageFiles> {
  const info = await stat(path).catch(() => null);
  if (!info) throw new Error(`Não encontrado: ${path}`);
  if (info.isDirectory()) return readPackageDir(path);
  return readPackageZip(await readFile(path));
}

function printReport(r: PackageReportDto, indent = ''): void {
  const what = r.id ? `${r.kind} '${r.id}' ${r.version ?? ''}`.trim() : 'pacote';
  const mark = r.ok ? '✔' : '✘';
  process.stdout.write(
    `${indent}${mark} ${what}: ${r.ok ? `compatível com o núcleo ${CORE_VERSION}` : r.status === 'ok' ? 'reprovado' : r.status}\n`,
  );
  for (const e of r.errors) process.stdout.write(`${indent}  erro: ${e}\n`);
  for (const w of r.warnings) process.stdout.write(`${indent}  aviso: ${w}\n`);
}

/** Metadados do catálogo a partir do manifesto. */
function entryFor(
  files: PackageFiles,
  report: PackageReportDto,
  url: string,
  publishedAt: string,
): CatalogPackage {
  const kind = report.kind!;
  const m = JSON.parse(files.get(MANIFEST_FILES[kind])!.toString('utf8')) as Record<
    string,
    unknown
  > & {
    name: CatalogPackage['name'];
    description?: CatalogPackage['description'];
    version: string;
    minPlatformVersion: string;
    license?: string;
    url?: string;
    author?: string;
    authors?: string[];
    apiVersion?: string;
    system?: { id: string; version: string };
    dependencies?: { id: string; version: string }[];
    capabilities?: { id: string }[];
  };
  const license = m.license?.trim();
  if (!license) throw new Error('Para publicar, informe "license" no manifesto');
  return CatalogPackageSchema.parse({
    kind,
    id: report.id,
    name: m.name,
    description: m.description ?? null,
    authors: m.authors ?? (m.author ? [m.author] : []),
    license,
    homepage: m.url ?? null,
    tags: [],
    versions: [
      {
        version: m.version,
        url,
        sha256: report.sha256,
        size: report.size,
        minPlatformVersion: m.minPlatformVersion,
        apiVersion: kind === 'module' ? (m.apiVersion ?? null) : null,
        system: kind === 'pack' ? (m.system ?? null) : null,
        dependencies: m.dependencies ?? [],
        capabilities: (m.capabilities ?? []).map((c) => c.id),
        publishedAt,
      },
    ],
  });
}

async function pack(
  dir: string,
  out: string,
  urlBase: string | null,
  date: string | undefined,
  opts: CheckOptions,
): Promise<number> {
  const files = await readPackageDir(dir);
  const report = await checkPackage(files, opts);
  await folderWarning(dir, report);
  printReport(report);
  if (!report.ok) return 1;
  const zip = zipPackage(files);
  const name = `${report.id}-${report.version}.zip`;
  const url = urlBase
    ? new URL(name, urlBase.endsWith('/') ? urlBase : urlBase + '/').toString()
    : name;
  const publishedAt = date ? new Date(date).toISOString() : new Date().toISOString();
  const entry = entryFor(files, report, url, publishedAt);
  await mkdir(out, { recursive: true });
  await writeFile(join(out, name), zip);
  const entryFile = join(out, `${report.id}-${report.version}.entry.json`);
  await writeFile(entryFile, JSON.stringify(entry, null, 2) + '\n');
  process.stdout.write(`  ${name} (${zip.length} bytes, sha256 ${sha256(zip)})\n  ${entryFile}\n`);
  return 0;
}

async function listJson(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listJson(full)));
    else if (e.name.endsWith('.json') && e.name !== 'index.json') out.push(full);
  }
  return out.sort();
}

/** Junta entradas (uma versão ou várias por arquivo) num índice válido. */
export async function buildIndex(
  files: string[],
  name: string,
  now: string,
): Promise<CatalogIndex> {
  const byKey = new Map<string, CatalogPackage>();
  for (const file of files) {
    const parsed = CatalogPackageSchema.safeParse(JSON.parse(await readFile(file, 'utf8')));
    if (!parsed.success) {
      const i = parsed.error.issues[0]!;
      throw new Error(`${basename(file)}: ${i.path.join('.') || '(raiz)'}: ${i.message}`);
    }
    const p = parsed.data;
    const key = `${p.kind}:${p.id}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { ...p, versions: [...p.versions] });
      continue;
    }
    for (const v of p.versions) {
      const same = prev.versions.find((x) => x.version === v.version);
      if (same && same.sha256 !== v.sha256) {
        throw new Error(`${key} ${v.version} aparece com sha256 diferentes`);
      }
      if (!same) prev.versions.push(v);
    }
    // Metadados da versão mais nova valem para o pacote.
    const newest = [...p.versions].sort((a, b) => compareVersions(b.version, a.version))[0]!;
    const prevNewest = [...prev.versions].sort((a, b) => compareVersions(b.version, a.version))[0]!;
    if (newest.version === prevNewest.version)
      Object.assign(prev, { ...p, versions: prev.versions });
  }
  const packages = [...byKey.values()]
    .map((p) => ({
      ...p,
      versions: p.versions.sort((a, b) => compareVersions(b.version, a.version)),
    }))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  return CatalogIndexSchema.parse({ format: CATALOG_FORMAT, name, updatedAt: now, packages });
}

async function catalogBuild(dir: string, out: string, name: string): Promise<number> {
  const index = await buildIndex(await listJson(dir), name, new Date().toISOString());
  await writeFile(out, JSON.stringify(index, null, 2) + '\n');
  const versions = index.packages.reduce((n, p) => n + p.versions.length, 0);
  process.stdout.write(`✔ ${out}: ${index.packages.length} pacotes, ${versions} versões\n`);
  return 0;
}

async function catalogCheck(url: string, opts: CheckOptions): Promise<number> {
  const index = await fetchIndex(url);
  let failed = 0;
  for (const p of index.packages) {
    for (const v of p.versions) {
      const label = `${p.kind} '${p.id}' ${v.version}`;
      try {
        const target = resolvePackageUrl(url, v.url);
        const buf = target.startsWith('file:')
          ? await readFile(fileURLToPath(target))
          : await safeDownload(target, v.size + 1);
        if (sha256(buf) !== v.sha256) throw new Error('sha256 não confere com o índice');
        if (buf.length !== v.size) throw new Error('tamanho não confere com o índice');
        const files = await readPackageZip(buf);
        const found = detectPackage(files);
        if ('error' in found) throw new Error(found.error);
        if (found.kind !== p.kind || found.id !== p.id) {
          throw new Error(`o zip contém ${found.kind} '${found.id}'`);
        }
        const report = await checkPackage(files, opts);
        if (report.version !== v.version) {
          report.ok = false;
          report.errors.push(`o manifesto diz versão ${report.version}`);
        }
        printReport(report);
        if (!report.ok) failed++;
      } catch (err) {
        failed++;
        process.stdout.write(`✘ ${label}: ${(err as Error).message}\n`);
      }
    }
  }
  const total = index.packages.reduce((n, p) => n + p.versions.length, 0);
  process.stdout.write(
    `${failed ? '✘' : '✔'} ${localize(index.name)}: ${total - failed}/${total} versões ok\n`,
  );
  return failed ? 1 : 0;
}

// Só roda como programa (os testes importam `buildIndex`).
if (process.argv[1] && /vttrpg\.(ts|js)$|cli\.js$/.test(process.argv[1])) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      process.stderr.write(`erro: ${(err as Error).message}\n`);
      process.exit(2);
    },
  );
}
