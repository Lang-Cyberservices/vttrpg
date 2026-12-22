/**
 * Catálogos de pacotes (M8): índices JSON em `CATALOG_URLS` (https ou file:),
 * guardados 10 min no Redis. A lista junta os índices com o que está em uso
 * e diz, para cada versão, se é compatível com este núcleo (RN-025, RN-115).
 */
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CORE_VERSION,
  API_VERSION,
  CatalogIndexSchema,
  compareVersions,
  isApiCompatible,
  isPlatformCompatible,
  satisfies,
  type CatalogIndex,
  type CatalogItemDto,
  type CatalogListDto,
  type CatalogPackage,
  type CatalogVersion,
  type PackageKind,
} from '@vttrpg/shared';
import type { AppContext } from '../context.js';
import { badRequest, notFound } from '../http/errors.js';
import { safeDownload } from '../modules/net.js';
import { sha256 } from './format.js';

const INDEX_MAX_BYTES = 5 * 1024 * 1024;
const CACHE_TTL_S = 600;

export interface LoadedCatalog {
  url: string;
  index: CatalogIndex;
}

/** Lê um índice (sem cache). */
export async function fetchIndex(url: string): Promise<CatalogIndex> {
  let raw: Buffer;
  if (url.startsWith('file:')) {
    const path = fileURLToPath(url);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw new Error('Arquivo do índice não encontrado');
    if (info.size > INDEX_MAX_BYTES) throw new Error('Índice grande demais');
    raw = await readFile(path);
  } else {
    raw = await safeDownload(url, INDEX_MAX_BYTES, 15_000);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new Error('Índice não é JSON válido');
  }
  const parsed = CatalogIndexSchema.safeParse(json);
  if (!parsed.success) {
    const i = parsed.error.issues[0]!;
    throw new Error(`Índice inválido: ${i.path.join('.') || '(raiz)'}: ${i.message}`);
  }
  return parsed.data;
}

function cacheKey(ctx: AppContext, url: string): string {
  const h = createHash('sha256').update(url).digest('hex').slice(0, 32);
  return `vtt-catalog:${ctx.config.NODE_ENV}:${h}`;
}

/** Todos os catálogos configurados; um que falha vira erro na lista e os outros seguem. */
export async function loadCatalogs(
  ctx: AppContext,
  refresh = false,
): Promise<{ catalogs: LoadedCatalog[]; errors: { url: string; error: string }[] }> {
  const catalogs: LoadedCatalog[] = [];
  const errors: { url: string; error: string }[] = [];
  await Promise.all(
    ctx.config.CATALOG_URLS.map(async (url) => {
      const key = cacheKey(ctx, url);
      try {
        if (!refresh) {
          const hit = await ctx.redis.get(key).catch(() => null);
          if (hit) {
            catalogs.push({ url, index: JSON.parse(hit) as CatalogIndex });
            return;
          }
        }
        const index = await fetchIndex(url);
        await ctx.redis.set(key, JSON.stringify(index), 'EX', CACHE_TTL_S).catch(() => undefined);
        catalogs.push({ url, index });
      } catch (err) {
        errors.push({ url, error: (err as Error).message });
      }
    }),
  );
  const order = ctx.config.CATALOG_URLS;
  catalogs.sort((a, b) => order.indexOf(a.url) - order.indexOf(b.url));
  return { catalogs, errors };
}

/**
 * Endereço do zip: relativo ao índice. Num índice `file:` o zip precisa estar
 * dentro da pasta do índice; num índice https, o zip também é https.
 */
export function resolvePackageUrl(indexUrl: string, versionUrl: string): string {
  let target: URL;
  try {
    target = new URL(versionUrl, indexUrl);
  } catch {
    throw badRequest('Endereço do pacote inválido');
  }
  if (indexUrl.startsWith('file:')) {
    if (target.protocol !== 'file:') throw badRequest('Catálogo local só aponta para arquivos');
    const base = dirname(fileURLToPath(indexUrl));
    const rel = relative(base, fileURLToPath(target));
    if (!rel || rel.startsWith('..') || rel.split(sep).includes('..')) {
      throw badRequest('O pacote precisa estar na pasta do catálogo');
    }
    return target.toString();
  }
  if (target.protocol !== 'https:') throw badRequest('Só https é permitido');
  return target.toString();
}

/** Baixa e confere uma versão do catálogo (tamanho e sha256 antes de tudo). */
export async function downloadVersion(
  indexUrl: string,
  v: CatalogVersion,
  maxBytes: number,
): Promise<Buffer> {
  if (v.size > maxBytes) throw badRequest('Pacote maior que o permitido neste servidor');
  const url = resolvePackageUrl(indexUrl, v.url);
  let buf: Buffer;
  if (url.startsWith('file:')) {
    const path = fileURLToPath(url);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw badRequest('Arquivo do pacote não encontrado');
    if (info.size > maxBytes) throw badRequest('Pacote maior que o permitido');
    buf = await readFile(path);
  } else {
    try {
      buf = await safeDownload(url, maxBytes);
    } catch (err) {
      throw badRequest(`Download falhou: ${(err as Error).message}`);
    }
  }
  if (sha256(buf) !== v.sha256) throw badRequest('O sha256 do pacote não confere com o catálogo');
  return buf;
}

/** Esta versão serve neste servidor? */
export function compatibility(
  ctx: Pick<AppContext, 'systems' | 'modules' | 'packs'>,
  kind: PackageKind,
  v: CatalogVersion,
): { compatible: boolean; reason: string | null } {
  const no = (reason: string) => ({ compatible: false, reason });
  if (!isPlatformCompatible(v.minPlatformVersion)) {
    return no(`Exige o núcleo ${v.minPlatformVersion}; este é ${CORE_VERSION}`);
  }
  if (kind === 'module' && v.apiVersion && !isApiCompatible(v.apiVersion)) {
    return no(`Exige a API ${v.apiVersion}; esta é ${API_VERSION}`);
  }
  if (v.system) {
    const sys = ctx.systems.usable(v.system.id);
    if (!sys) return no(`Precisa do sistema '${v.system.id}'`);
    if (!satisfies(sys.version, v.system.version)) {
      return no(`Precisa de '${v.system.id}' ${v.system.version}; instalado ${sys.version}`);
    }
  }
  for (const dep of v.dependencies) {
    const version =
      kind === 'system'
        ? (ctx.systems.usable(dep.id)?.version ?? null)
        : kind === 'module'
          ? (ctx.modules.usable(dep.id)?.manifest.version ?? null)
          : (ctx.packs.get(dep.id)?.manifest?.version ?? null);
    if (!version) return no(`Depende de '${dep.id}', que não está instalado`);
    if (!satisfies(version, dep.version)) {
      return no(`Depende de '${dep.id}' ${dep.version}; instalado ${version}`);
    }
  }
  return { compatible: true, reason: null };
}

/** Lista para a administração: um item por pacote de cada catálogo. */
export async function catalogList(ctx: AppContext, refresh = false): Promise<CatalogListDto> {
  const { catalogs, errors } = await loadCatalogs(ctx, refresh);
  const current = ctx.packages.current();
  const items: CatalogItemDto[] = [];
  for (const { url, index } of catalogs) {
    for (const p of index.packages) items.push(toItem(ctx, url, index.name, p, current));
  }
  items.sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  return { items, errors, fetchedAt: new Date().toISOString() };
}

function toItem(
  ctx: AppContext,
  url: string,
  catalogName: string,
  p: CatalogPackage,
  current: Map<string, { version: string | null; origin: 'bundled' | 'installed' }>,
): CatalogItemDto {
  const versions = [...p.versions]
    .sort((a, b) => compareVersions(b.version, a.version))
    .map((v) => ({
      version: v.version,
      ...compatibility(ctx, p.kind, v),
      publishedAt: v.publishedAt,
      changelog: v.changelog,
      capabilities: v.capabilities,
      size: v.size,
    }));
  const latestCompatible = versions.find((v) => v.compatible)?.version ?? null;
  const now = current.get(`${p.kind}:${p.id}`);
  const installedVersion = now?.version ?? null;
  return {
    kind: p.kind,
    id: p.id,
    name: p.name,
    description: p.description,
    authors: p.authors,
    license: p.license,
    homepage: p.homepage,
    tags: p.tags,
    catalog: { url, name: catalogName },
    versions,
    latestCompatible,
    installedVersion,
    origin: now?.origin ?? null,
    updateAvailable:
      !!latestCompatible &&
      !!installedVersion &&
      compareVersions(latestCompatible, installedVersion) > 0,
  };
}

/** Acha uma versão num catálogo configurado (o endereço precisa estar em `CATALOG_URLS`). */
export async function findVersion(
  ctx: AppContext,
  catalogUrl: string,
  kind: PackageKind,
  id: string,
  version: string,
): Promise<CatalogVersion> {
  if (!ctx.config.CATALOG_URLS.includes(catalogUrl)) {
    throw badRequest('Catálogo não configurado neste servidor');
  }
  const { catalogs, errors } = await loadCatalogs(ctx);
  const cat = catalogs.find((c) => c.url === catalogUrl);
  if (!cat) throw badRequest(errors.find((e) => e.url === catalogUrl)?.error ?? 'Catálogo fora');
  const pkg = cat.index.packages.find((p) => p.kind === kind && p.id === id);
  const v = pkg?.versions.find((x) => x.version === version);
  if (!v) throw notFound('Versão não encontrada no catálogo');
  const compat = compatibility(ctx, kind, v);
  if (!compat.compatible) throw badRequest(`Versão incompatível: ${compat.reason}`);
  return v;
}
