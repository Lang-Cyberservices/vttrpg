/**
 * Diário da campanha (RN-090..094): documentos em Markdown com visibilidade,
 * associações por links `vtt:`, histórico de versões e registro de sessões.
 */
import { z } from 'zod';
import { MAX_DOCUMENT_LENGTH } from './compendium.js';

const Id = z.number().int().positive();

export const DOC_KINDS = ['page', 'session'] as const;
export type DocKind = (typeof DOC_KINDS)[number];

/** RN-091: só o mestre (e o dono), todos, ou jogadores escolhidos. */
export const DOC_VISIBILITIES = ['gm', 'all', 'users'] as const;
export type DocVisibility = (typeof DOC_VISIBILITIES)[number];

export const LINK_TARGETS = ['actor', 'scene', 'token', 'doc'] as const;
export type LinkTarget = (typeof LINK_TARGETS)[number];

/** Quantas versões guardar por documento (RN-093). */
export const MAX_DOCUMENT_VERSIONS = 50;
/** Gravações do mesmo usuário dentro deste intervalo atualizam a última versão. */
export const VERSION_COALESCE_MS = 10 * 60_000;

const Text = (max: number) => z.string().max(max);

/** RN-094: dados de uma sessão realizada; o resumo é o conteúdo do documento. */
export const SessionInfoSchema = z.object({
  date: z
    .string()
    .regex(/^(\d{4}-\d{2}-\d{2})?$/, 'Data inválida (AAAA-MM-DD)')
    .default(''),
  participants: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
  events: Text(10_000).default(''),
  rewards: Text(10_000).default(''),
  pending: Text(10_000).default(''),
});
export type SessionInfo = z.output<typeof SessionInfoSchema>;

const LINK_RE = /\]\(vtt:(actor|scene|token|doc)\/(\d{1,15})\)/g;

/** Associações (RN-092) a partir dos links `[texto](vtt:actor/12)` do conteúdo. */
export function extractLinks(content: string): { type: LinkTarget; id: number }[] {
  const seen = new Set<string>();
  const out: { type: LinkTarget; id: number }[] = [];
  for (const m of content.matchAll(LINK_RE)) {
    const key = `${m[1]}:${m[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ type: m[1] as LinkTarget, id: Number(m[2]) });
    if (out.length >= 200) break;
  }
  return out;
}

export interface DocumentSummaryDto {
  id: number;
  kind: DocKind;
  folder: string;
  title: string;
  visibility: DocVisibility;
  ownerId: number;
  /** Só para o mestre e o dono. */
  sharedWith: number[] | null;
  canEdit: boolean;
  sort: number;
  version: number;
  updatedAt: string;
}

export interface DocumentDto extends DocumentSummaryDto {
  content: string;
  session: SessionInfo | null;
}

/** Nota associada a um ator, token ou cena. */
export interface DocumentNoteDto {
  id: number;
  title: string;
  kind: DocKind;
}

export interface DocumentVersionDto {
  id: number;
  n: number;
  title: string;
  userId: number | null;
  createdAt: string;
}

const Fields = {
  kind: z.enum(DOC_KINDS),
  title: z.string().trim().min(1).max(150),
  folder: z.string().trim().max(60),
  content: z.string().max(MAX_DOCUMENT_LENGTH),
  visibility: z.enum(DOC_VISIBILITIES),
  sharedWith: z.array(Id).max(50),
  session: SessionInfoSchema.nullable(),
  sort: z.number().int().min(0).max(100_000),
};

export const CreateDocumentSchema = z.object({
  kind: Fields.kind.default('page'),
  title: Fields.title,
  folder: Fields.folder.default(''),
  content: Fields.content.default(''),
  visibility: Fields.visibility.default('gm'),
  sharedWith: Fields.sharedWith.default([]),
  session: Fields.session.default(null),
});
export type CreateDocumentInput = z.input<typeof CreateDocumentSchema>;

export const UpdateDocumentSchema = z.object({
  id: Id,
  version: z.number().int().positive(),
  patch: z
    .object({
      title: Fields.title,
      folder: Fields.folder,
      content: Fields.content,
      visibility: Fields.visibility,
      sharedWith: Fields.sharedWith,
      session: Fields.session,
      sort: Fields.sort,
    })
    .partial(),
});
export type DocumentPatch = z.infer<typeof UpdateDocumentSchema>['patch'];

export const DocumentIdSchema = z.object({ id: Id });
export const DocumentVersionSchema = z.object({ id: Id, versionId: Id });
export const RestoreDocumentSchema = z.object({
  id: Id,
  versionId: Id,
  version: z.number().int().positive(),
});
