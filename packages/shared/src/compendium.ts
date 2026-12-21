/**
 * Compêndios (RN-080..084): pacotes de conteúdo em disco, compêndios da
 * campanha e a biblioteca pessoal de cada usuário. Uma entrada é um ator (com
 * itens embutidos), um item solto ou um documento.
 */
import { z } from 'zod';
import { LocalizedSchema, type Localized } from './i18n.js';
import {
  FieldKeySchema,
  MAX_TEXT_LENGTH,
  SheetError,
  sheetPaths,
  validateSheetChanges,
  type FieldDef,
  type SheetValues,
} from './sheet.js';
import {
  RangeSchema,
  SemverSchema,
  SystemIdSchema,
  type ActorTypeView,
  type ItemTypeView,
} from './systems.js';

const Id = z.number().int().positive();

export const ENTRY_KINDS = ['actor', 'item', 'document'] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

export const COMPENDIUM_SCOPES = ['campaign', 'user'] as const;
export type CompendiumScope = (typeof COMPENDIUM_SCOPES)[number];

/** Tamanho máximo de um documento (Markdown). */
export const MAX_DOCUMENT_LENGTH = 200_000;

const Values = z
  .record(
    z.string().max(80),
    z.union([z.number().finite(), z.string().max(MAX_TEXT_LENGTH), z.boolean()]),
  )
  .refine((v) => Object.keys(v).length <= 300, { message: 'No máximo 300 campos' });

export const EntryItemSchema = z.object({
  type: FieldKeySchema,
  name: z.string().trim().min(1).max(100),
  data: Values.default({}),
  quantity: z.number().int().min(0).max(1_000_000).default(1),
  slot: FieldKeySchema.nullable().default(null),
});
export type EntryItem = z.output<typeof EntryItemSchema>;

/** Conteúdo de uma entrada, sem identificação: é o que entra no hash (RN-083). */
export const EntryContentSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('actor'),
    type: FieldKeySchema,
    data: Values.default({}),
    items: z.array(EntryItemSchema).max(200).default([]),
  }),
  z.object({
    kind: z.literal('item'),
    type: FieldKeySchema,
    data: Values.default({}),
    quantity: z.number().int().min(0).max(1_000_000).default(1),
  }),
  z.object({
    kind: z.literal('document'),
    content: z.string().max(MAX_DOCUMENT_LENGTH),
  }),
]);
export type EntryContent = z.output<typeof EntryContentSchema>;

export const EntryKeySchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Chave inválida (letras minúsculas, números, - e _)');
const ImageFileSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_.-]{0,99}\.(png|jpe?g|webp)$/, 'Imagem inválida (png, jpg ou webp)');

/** Entrada dentro de um `pack.json`. */
export const PackEntrySchema = z.intersection(
  z.object({
    key: EntryKeySchema,
    name: z.string().trim().min(1).max(100),
    image: ImageFileSchema.optional(),
    /** Pasta de organização na lista (ex.: "Criaturas/ND 1"). */
    folder: z.string().trim().max(60).optional(),
  }),
  EntryContentSchema,
);
export type PackEntry = z.output<typeof PackEntrySchema>;

/** Manifesto de um pacote de conteúdo (RN-084). */
export const PackManifestSchema = z
  .object({
    id: SystemIdSchema,
    name: LocalizedSchema,
    description: LocalizedSchema.optional(),
    version: SemverSchema,
    minPlatformVersion: SemverSchema,
    license: z.string().max(100),
    attribution: z.string().max(2000).optional(),
    authors: z.array(z.string().trim().min(1).max(200)).min(1).max(20),
    url: z.url().optional(),
    /** Sistema do conteúdo; ausente = pacote independente (RN-081). */
    system: z.object({ id: SystemIdSchema, version: RangeSchema }).optional(),
    dependencies: z
      .array(z.object({ id: SystemIdSchema, version: RangeSchema }))
      .max(20)
      .default([]),
    entries: z.array(z.unknown()).max(5000).default([]),
  })
  .superRefine((m, ctx) => {
    const seen = new Set<string>();
    m.entries.forEach((e, i) => {
      const key = (e as { key?: unknown } | null)?.key;
      if (typeof key !== 'string') return;
      if (seen.has(key)) {
        ctx.addIssue({ code: 'custom', path: ['entries', i], message: `Chave repetida '${key}'` });
      }
      seen.add(key);
    });
  });
export type PackManifest = z.output<typeof PackManifestSchema>;

/**
 * Fonte de conteúdo como texto: `pack:<id>` (pacote em disco) ou
 * `compendium:<id>` (compêndio da campanha ou biblioteca pessoal).
 */
export const SourceIdSchema = z
  .string()
  .regex(/^(pack:[a-z][a-z0-9-]{1,40}|compendium:\d{1,15})$/, 'Fonte inválida');

export function parseSourceId(
  source: string,
): { kind: 'pack'; id: string } | { kind: 'compendium'; id: number } | null {
  const m = /^(pack|compendium):(.+)$/.exec(source);
  if (!m) return null;
  if (m[1] === 'pack') return { kind: 'pack', id: m[2]! };
  const id = Number(m[2]);
  return Number.isSafeInteger(id) && id > 0 ? { kind: 'compendium', id } : null;
}

/** Origem de um ator ou item importado (RN-083). */
export interface SourceRef {
  /** `pack:<id>/<key>` ou `compendium:<id>/<entryId>`. */
  ref: string;
  /** Hash do conteúdo no momento da importação (ou da última atualização). */
  hash: string;
  /** Nome da fonte quando importado, para exibir mesmo se ela sumir. */
  label: string;
  importedAt: string;
}

/** JSON canônico (chaves ordenadas), base do hash de conteúdo. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Tipos de ator e de item contra os quais uma entrada é conferida. */
export interface EntryTarget {
  actorTypes: Pick<ActorTypeView, 'id' | 'fields'>[];
  itemTypes: Pick<ItemTypeView, 'id' | 'fields' | 'actorTypes' | 'slots'>[];
}

function cleanValues(fields: FieldDef[], data: SheetValues, dropUnknown: boolean): SheetValues {
  let input = data;
  if (dropUnknown) {
    const paths = sheetPaths({ fields });
    input = Object.fromEntries(
      Object.entries(data).filter(([k]) => paths.has(k) && !paths.get(k)!.derived),
    );
  }
  return validateSheetChanges({ fields }, input) as SheetValues;
}

/**
 * Confere uma entrada contra o sistema (tipos, campos, slots) e devolve o
 * conteúdo normalizado ou o motivo da recusa. `dropUnknown` ignora campos que
 * o sistema não tem (campanha com campos personalizados) em vez de recusar.
 */
export function validateEntryContent(
  content: EntryContent,
  target: EntryTarget | null,
  opts: { dropUnknown?: boolean } = {},
): { content: EntryContent; error: null } | { content: null; error: string } {
  if (content.kind === 'document') return { content, error: null };
  if (!target) return { content: null, error: 'Conteúdo sem sistema só pode ter documentos' };
  const drop = !!opts.dropUnknown;
  const checkItem = (type: string, data: SheetValues, actorType?: string, slot?: string | null) => {
    const it = target.itemTypes.find((x) => x.id === type);
    if (!it) throw new SheetError(`Tipo de item '${type}' não existe no sistema`);
    if (actorType && it.actorTypes.length && !it.actorTypes.includes(actorType)) {
      throw new SheetError(`Itens '${type}' não servem para '${actorType}'`);
    }
    if (slot && !it.slots.includes(slot)) {
      throw new SheetError(`Itens '${type}' não vão no espaço '${slot}'`);
    }
    return cleanValues(it.fields, data, drop);
  };
  try {
    if (content.kind === 'item') {
      return { content: { ...content, data: checkItem(content.type, content.data) }, error: null };
    }
    const at = target.actorTypes.find((x) => x.id === content.type);
    if (!at) throw new SheetError(`Tipo de ator '${content.type}' não existe no sistema`);
    const items = content.items.map((i) => ({
      ...i,
      data: checkItem(i.type, i.data, content.type, i.slot),
    }));
    return {
      content: { ...content, data: cleanValues(at.fields, content.data, drop), items },
      error: null,
    };
  } catch (err) {
    if (err instanceof SheetError) return { content: null, error: err.message };
    throw err;
  }
}

// ---------- DTOs ----------

export interface CompendiumSourceDto {
  source: string;
  kind: 'pack' | CompendiumScope;
  name: Localized;
  description: Localized | null;
  systemId: string | null;
  /** Versão do pacote (semver) ou da linha (escrita otimista). */
  version: string | number;
  license: string | null;
  attribution: string | null;
  authors: string[];
  editable: boolean;
  /** Só compêndios da campanha. */
  playerVisible: boolean | null;
  counts: Record<EntryKind, number>;
  /** Pacote com problema (sistema, dependência, entradas inválidas). */
  errors: string[];
}

export interface EntrySummaryDto {
  source: string;
  key: string;
  kind: EntryKind;
  type: string | null;
  name: string;
  folder: string | null;
  imageUrl: string | null;
  /** Entrada que não pode ser importada (tipo ou campo desconhecido). */
  error: string | null;
}

export interface EntryDto extends EntrySummaryDto {
  content: EntryContent;
  hash: string;
  /** Escrita otimista (entradas de compêndio). */
  version: number | null;
}

export interface SourceStatusDto {
  source: SourceRef | null;
  /** A origem ainda existe. */
  available: boolean;
  /** O conteúdo da origem mudou desde a importação. */
  updateAvailable: boolean;
  /** O que atualizar substituiria: campos, `@name` e `@items`. */
  changed: string[];
}

// ---------- Operações ----------

export const CompendiumEntriesSchema = z.object({
  source: SourceIdSchema,
  kind: z.enum(ENTRY_KINDS).optional(),
  type: FieldKeySchema.optional(),
  q: z.string().trim().max(100).optional(),
  offset: z.number().int().min(0).max(100_000).default(0),
  limit: z.number().int().min(1).max(500).default(200),
});

export const CompendiumEntrySchema = z.object({ source: SourceIdSchema, key: EntryKeySchema });

export const CreateCompendiumSchema = z.object({
  scope: z.enum(COMPENDIUM_SCOPES),
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(1000).default(''),
  /** Ausente = o sistema da campanha; null = independente. */
  systemId: SystemIdSchema.nullable().optional(),
  playerVisible: z.boolean().default(false),
});

export const UpdateCompendiumSchema = z.object({
  id: Id,
  version: z.number().int().positive(),
  patch: z
    .object({
      name: z.string().trim().min(1).max(100),
      description: z.string().trim().max(1000),
      playerVisible: z.boolean(),
    })
    .partial(),
});

export const IdOnlySchema = z.object({ id: Id });

/** Salvar no compêndio: de um ator, token não vinculado, item ou documento. */
export const SaveEntrySchema = z
  .object({
    compendiumId: Id,
    actorId: Id.optional(),
    tokenId: Id.optional(),
    itemId: Id.optional(),
    documentId: Id.optional(),
    /** Sobrescreve esta entrada em vez de criar outra. */
    entryId: Id.optional(),
  })
  .refine(
    (v) =>
      [v.actorId, v.tokenId, v.itemId, v.documentId].filter((x) => x !== undefined).length === 1,
    { message: 'Informe exatamente um entre actorId, tokenId, itemId e documentId' },
  );

export const UpdateEntrySchema = z.object({
  id: Id,
  version: z.number().int().positive(),
  patch: z
    .object({
      name: z.string().trim().min(1).max(100),
      folder: z.string().trim().max(60).nullable(),
    })
    .partial(),
});

/** Importar para a campanha (RN-082); `actorId` põe itens no inventário dele. */
export const ImportEntriesSchema = z.object({
  source: SourceIdSchema,
  keys: z.array(EntryKeySchema).min(1).max(100),
  actorId: Id.optional(),
});

export interface ImportResultDto {
  actorIds: number[];
  itemIds: number[];
  documentIds: number[];
}

/**
 * Ator da campanha para uma entrada (arrastar para o mapa): reaproveita o que
 * já veio da mesma origem ou importa agora. O cliente cria o token em seguida.
 */
export const ActorForEntrySchema = z.object({ source: SourceIdSchema, key: EntryKeySchema });

export const SourceStatusSchema = z.object({ actorId: Id });
export const UpdateFromSourceSchema = z.object({
  actorId: Id,
  version: z.number().int().positive(),
  /** Confirmação explícita: nunca se atualiza sem ela (RN-083). */
  confirm: z.literal(true),
});
