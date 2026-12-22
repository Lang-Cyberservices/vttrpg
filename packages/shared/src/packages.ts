/**
 * Pacotes distribuíveis (M8): sistemas, módulos e pacotes de conteúdo num zip,
 * catálogos remotos que os listam e o relatório de verificação. O mesmo
 * formato vale para o envio pelo administrador, para a CLI `vttrpg` e para o
 * repositório de catálogo.
 */
import { z } from 'zod';
import { CAPABILITIES } from './modules.js';
import { LocalizedSchema, type Localized } from './i18n.js';
import { RangeSchema, SemverSchema, SystemIdSchema } from './systems.js';

export const PACKAGE_KINDS = ['system', 'module', 'pack'] as const;
export type PackageKind = (typeof PACKAGE_KINDS)[number];

/** Arquivo de manifesto de cada tipo: exatamente um na raiz do zip. */
export const MANIFEST_FILES: Record<PackageKind, string> = {
  system: 'system.json',
  module: 'module.json',
  pack: 'pack.json',
};

export const PACKAGE_LIMITS = {
  /** Zip compactado. */
  maxZipBytes: 50 * 1024 * 1024,
  /** Soma dos arquivos descompactados. */
  maxUnzippedBytes: 100 * 1024 * 1024,
  maxFiles: 2000,
  /** Um arquivo descompactado. */
  maxFileBytes: 20 * 1024 * 1024,
} as const;

export const PACKAGE_EXTENSIONS = [
  'json',
  'js',
  'html',
  'css',
  'png',
  'jpg',
  'webp',
  'svg',
  'md',
  'txt',
  'woff2',
] as const;

const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;

/**
 * Caminho aceito dentro de um pacote: relativo, segmentos simples (sem `..`,
 * sem começar por ponto), no máximo 8 níveis e extensão permitida.
 */
export function isSafePackagePath(name: string): boolean {
  if (name.length > 300 || name.includes('\\')) return false;
  const parts = name.split('/');
  if (parts.length > 8) return false;
  if (!parts.every((p) => SEGMENT.test(p) && !p.includes('..'))) return false;
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return name.includes('.') && (PACKAGE_EXTENSIONS as readonly string[]).includes(ext);
}

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/, 'sha256 inválido');

export const CatalogVersionSchema = z.object({
  version: SemverSchema,
  /** Absoluta (https) ou relativa ao endereço do índice. */
  url: z.string().trim().min(1).max(1000),
  sha256: Sha256Schema,
  size: z.number().int().positive().max(PACKAGE_LIMITS.maxZipBytes),
  minPlatformVersion: SemverSchema,
  /** Só módulos. */
  apiVersion: RangeSchema.nullable().default(null),
  /** Sistema exigido por um pacote de conteúdo ou módulo. */
  system: z.object({ id: SystemIdSchema, version: RangeSchema }).nullable().default(null),
  dependencies: z
    .array(z.object({ id: SystemIdSchema, version: RangeSchema }))
    .max(20)
    .default([]),
  capabilities: z.array(z.enum(CAPABILITIES)).max(CAPABILITIES.length).default([]),
  publishedAt: z.iso.datetime().nullable().default(null),
  changelog: z.string().max(2000).nullable().default(null),
});
export type CatalogVersion = z.infer<typeof CatalogVersionSchema>;

export const CatalogPackageSchema = z.object({
  kind: z.enum(PACKAGE_KINDS),
  id: SystemIdSchema,
  name: LocalizedSchema,
  description: LocalizedSchema.nullable().default(null),
  authors: z.array(z.string().trim().min(1).max(200)).min(1).max(20),
  license: z.string().trim().min(1).max(100),
  homepage: z.url().nullable().default(null),
  tags: z.array(z.string().trim().min(1).max(30)).max(10).default([]),
  versions: z.array(CatalogVersionSchema).min(1).max(200),
});
export type CatalogPackage = z.infer<typeof CatalogPackageSchema>;

export const CATALOG_FORMAT = 1;

export const CatalogIndexSchema = z
  .object({
    format: z.literal(CATALOG_FORMAT),
    name: z.string().trim().min(1).max(100),
    updatedAt: z.iso.datetime(),
    packages: z.array(CatalogPackageSchema).max(5000),
  })
  .superRefine((idx, ctx) => {
    const seen = new Set<string>();
    idx.packages.forEach((p, i) => {
      const key = `${p.kind}:${p.id}`;
      if (seen.has(key)) {
        ctx.addIssue({ code: 'custom', path: ['packages', i], message: `${key} repetido` });
      }
      seen.add(key);
      const versions = new Set<string>();
      p.versions.forEach((v, j) => {
        if (versions.has(v.version)) {
          ctx.addIssue({
            code: 'custom',
            path: ['packages', i, 'versions', j],
            message: `Versão ${v.version} repetida`,
          });
        }
        versions.add(v.version);
      });
    });
  });
export type CatalogIndex = z.infer<typeof CatalogIndexSchema>;

/** Resultado da verificação de um pacote (envio, catálogo ou CLI). */
export interface PackageReportDto {
  ok: boolean;
  kind: PackageKind | null;
  id: string | null;
  version: string | null;
  name: Localized | null;
  status: string;
  errors: string[];
  warnings: string[];
  capabilities: string[];
  sha256: string | null;
  size: number;
  files: number;
  /** O que este pacote substitui, se já houver um com o mesmo id. */
  replaces: { version: string | null; origin: PackageOrigin } | null;
}

export type PackageOrigin = 'bundled' | 'installed';

export interface InstalledPackageDto {
  kind: PackageKind;
  id: string;
  name: Localized;
  version: string | null;
  status: string;
  errors: string[];
  origin: PackageOrigin;
  /** Versão embutida que fica por baixo de um pacote instalado. */
  bundledVersion: string | null;
  installed: {
    version: string;
    sha256: string;
    size: number;
    source: string;
    installedAt: string;
    installedBy: string | null;
  } | null;
  /** Campanhas que usam (sistemas) ou ativam (módulos) este pacote. */
  usedBy: number;
}

export interface CatalogVersionDto {
  version: string;
  compatible: boolean;
  reason: string | null;
  publishedAt: string | null;
  changelog: string | null;
  capabilities: string[];
  size: number;
}

export interface CatalogItemDto {
  kind: PackageKind;
  id: string;
  name: Localized;
  description: Localized | null;
  authors: string[];
  license: string;
  homepage: string | null;
  tags: string[];
  catalog: { url: string; name: string };
  versions: CatalogVersionDto[];
  latestCompatible: string | null;
  installedVersion: string | null;
  origin: PackageOrigin | null;
  updateAvailable: boolean;
}

export interface CatalogListDto {
  items: CatalogItemDto[];
  /** Catálogos que falharam, com o motivo (os outros seguem valendo). */
  errors: { url: string; error: string }[];
  fetchedAt: string;
}

export const InstallFromCatalogSchema = z.object({
  catalogUrl: z.string().trim().min(1).max(1000),
  kind: z.enum(PACKAGE_KINDS),
  id: SystemIdSchema,
  version: SemverSchema,
});

/** Exportar um compêndio como pacote de conteúdo. */
export const ExportPackSchema = z.object({
  id: SystemIdSchema,
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).optional(),
  version: SemverSchema.default('1.0.0'),
  license: z.string().trim().min(1).max(100),
  attribution: z.string().trim().max(2000).optional(),
  authors: z.array(z.string().trim().min(1).max(200)).min(1).max(20),
});
export type ExportPackInput = z.input<typeof ExportPackSchema>;
