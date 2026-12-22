/**
 * Formato de pacote (M8): um zip com os arquivos da pasta do pacote na raiz e
 * exatamente um manifesto (`system.json`, `module.json` ou `pack.json`).
 * Leitura com limites, nomes estritos e zip determinístico para publicação.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { Readable } from 'node:stream';
import { zipSync } from 'fflate';
import {
  MANIFEST_FILES,
  PACKAGE_KINDS,
  PACKAGE_LIMITS,
  SystemIdSchema,
  isSafePackagePath,
  type PackageKind,
} from '@vttrpg/shared';
import { badRequest } from '../http/errors.js';
import { readZipStream } from '../lib/zip.js';

export type PackageFiles = Map<string, Buffer>;

/** Arquivos que ferramentas de sistema colocam no zip e que não fazem parte do pacote. */
const JUNK = /(^|\/)(__MACOSX(\/|$)|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/;

export function sha256(buf: Buffer | Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** Lê o zip de um pacote. Aceita os arquivos na raiz ou dentro de uma única pasta. */
export async function readPackageZip(
  buf: Buffer,
  maxBytes: number = PACKAGE_LIMITS.maxZipBytes,
): Promise<PackageFiles> {
  const raw = await readZipStream(Readable.from([buf]), {
    maxBytes,
    maxEntries: PACKAGE_LIMITS.maxFiles + 100,
    maxTotalBytes: PACKAGE_LIMITS.maxUnzippedBytes,
    limitFor: (name) => {
      if (JUNK.test(name)) return null;
      const inner = name.includes('/') ? name.slice(name.indexOf('/') + 1) : name;
      if (!isSafePackagePath(name) && !(name.includes('/') && isSafePackagePath(inner))) {
        return badRequest(`Arquivo não permitido no pacote: '${name.slice(0, 120)}'`);
      }
      return PACKAGE_LIMITS.maxFileBytes;
    },
  });
  const files = stripTopFolder(raw);
  if (files.size > PACKAGE_LIMITS.maxFiles) throw badRequest('Arquivos demais no pacote');
  for (const name of files.keys()) {
    if (!isSafePackagePath(name)) throw badRequest(`Arquivo não permitido no pacote: '${name}'`);
  }
  return files;
}

/** Um zip feito a partir da pasta (`meu-modulo/module.json`) vira a raiz do pacote. */
function stripTopFolder(files: PackageFiles): PackageFiles {
  const manifests = Object.values(MANIFEST_FILES);
  if ([...files.keys()].some((n) => manifests.includes(n))) return files;
  const tops = new Set([...files.keys()].map((n) => (n.includes('/') ? n.split('/')[0] : '')));
  if (tops.size !== 1 || tops.has('')) return files;
  const top = [...tops][0]!;
  const out: PackageFiles = new Map();
  for (const [name, buf] of files) out.set(name.slice(top.length + 1), buf);
  return out;
}

export interface DetectedPackage {
  kind: PackageKind;
  id: string;
  manifest: string;
}

/** Tipo e id pelo manifesto; erro legível quando não dá para saber. */
export function detectPackage(files: PackageFiles): DetectedPackage | { error: string } {
  const kinds = PACKAGE_KINDS.filter((k) => files.has(MANIFEST_FILES[k]));
  if (kinds.length === 0) {
    return { error: 'Nenhum manifesto na raiz (system.json, module.json ou pack.json)' };
  }
  if (kinds.length > 1) return { error: `Mais de um manifesto na raiz: ${kinds.join(', ')}` };
  const kind = kinds[0]!;
  const manifest = MANIFEST_FILES[kind];
  let id: unknown;
  try {
    id = (JSON.parse(files.get(manifest)!.toString('utf8')) as { id?: unknown }).id;
  } catch (err) {
    return { error: `${manifest} não é JSON válido: ${(err as Error).message}` };
  }
  const parsed = SystemIdSchema.safeParse(id);
  if (!parsed.success) return { error: `${manifest}: id ausente ou inválido` };
  return { kind, id: parsed.data, manifest };
}

export async function writePackageFiles(files: PackageFiles, dir: string): Promise<void> {
  for (const [name, buf] of files) {
    const target = join(dir, ...name.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, buf);
  }
}

/** Lê uma pasta de pacote do disco (CLI), com as mesmas regras de nome do zip. */
export async function readPackageDir(dir: string): Promise<PackageFiles> {
  const files: PackageFiles = new Map();
  const walk = async (current: string): Promise<void> => {
    for (const e of await readdir(current, { withFileTypes: true })) {
      if (e.name.startsWith('.') || JUNK.test(e.name)) continue;
      const full = join(current, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules') continue;
        await walk(full);
        continue;
      }
      if (!e.isFile()) continue; // links ficam de fora
      const name = relative(dir, full).split(sep).join('/');
      if (!isSafePackagePath(name)) throw badRequest(`Arquivo não permitido no pacote: '${name}'`);
      const info = await stat(full);
      if (info.size > PACKAGE_LIMITS.maxFileBytes) throw badRequest(`'${name}' grande demais`);
      files.set(name, await readFile(full));
      if (files.size > PACKAGE_LIMITS.maxFiles) throw badRequest('Arquivos demais no pacote');
    }
  };
  await walk(dir);
  return files;
}

/** Zip determinístico: mesma entrada, mesmos bytes (ordem e datas fixas). */
export function zipPackage(files: PackageFiles): Buffer {
  const mtime = new Date('2000-01-01T00:00:00Z');
  const entries: Record<string, [Uint8Array, { mtime: Date; level: 6 | 0 }]> = {};
  for (const name of [...files.keys()].sort()) {
    const level = /\.(png|jpg|webp|woff2)$/i.test(name) ? 0 : 6;
    entries[name] = [files.get(name)!, { mtime, level }];
  }
  return Buffer.from(zipSync(entries));
}
