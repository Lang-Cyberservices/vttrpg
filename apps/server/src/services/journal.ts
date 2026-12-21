/**
 * Diário (RN-090..094): quem vê cada documento, associações a partir dos links
 * `vtt:` e histórico de versões. Usado pelos handlers do diário, pela
 * importação do compêndio e pelo import/export de campanha.
 */
import { and, asc, desc, eq, inArray, lt } from 'drizzle-orm';
import {
  MAX_DOCUMENT_VERSIONS,
  VERSION_COALESCE_MS,
  extractLinks,
  type DocumentDto,
  type DocumentSummaryDto,
  type SessionInfo,
  type Viewer,
} from '@vttrpg/shared';
import type { Database } from '../db/client.js';
import { documentLinks, documentShares, documentVersions, documents } from '../db/schema.js';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
export type DocumentRow = typeof documents.$inferSelect;

/** RN-091: o mestre vê tudo; o dono vê os seus; os outros, `all` ou `users` com eles. */
export function canSeeDocument(doc: DocumentRow, shares: number[], viewer: Viewer): boolean {
  if (viewer.role === 'gm' || doc.ownerId === viewer.userId) return true;
  if (doc.visibility === 'all') return true;
  return doc.visibility === 'users' && shares.includes(viewer.userId);
}

/** Editar: o mestre e o dono (observadores nunca). */
export function canEditDocument(doc: DocumentRow, viewer: Viewer): boolean {
  if (viewer.role === 'gm') return true;
  return viewer.role === 'player' && doc.ownerId === viewer.userId;
}

export async function sharesOf(db: Database | Tx, ids: number[]): Promise<Map<number, number[]>> {
  const out = new Map<number, number[]>();
  if (ids.length === 0) return out;
  const rows = await db
    .select()
    .from(documentShares)
    .where(inArray(documentShares.documentId, ids));
  for (const r of rows) {
    const list = out.get(r.documentId) ?? [];
    list.push(r.userId);
    out.set(r.documentId, list);
  }
  return out;
}

export function toDocumentSummary(
  doc: DocumentRow,
  shares: number[],
  viewer: Viewer,
): DocumentSummaryDto {
  const privileged = viewer.role === 'gm' || doc.ownerId === viewer.userId;
  return {
    id: doc.id,
    kind: doc.kind,
    folder: doc.folder,
    title: doc.title,
    visibility: doc.visibility,
    ownerId: doc.ownerId,
    sharedWith: privileged ? [...shares].sort((a, b) => a - b) : null,
    canEdit: canEditDocument(doc, viewer),
    sort: doc.sort,
    version: doc.version,
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export function toDocumentDto(doc: DocumentRow, shares: number[], viewer: Viewer): DocumentDto {
  return {
    ...toDocumentSummary(doc, shares, viewer),
    content: doc.content,
    session: doc.kind === 'session' ? (doc.session ?? null) : null,
  };
}

/** Recalcula as associações (RN-092) a partir do conteúdo. */
export async function writeLinks(db: Database | Tx, documentId: number, content: string) {
  await db.delete(documentLinks).where(eq(documentLinks.documentId, documentId));
  const links = extractLinks(content);
  if (links.length === 0) return;
  await db
    .insert(documentLinks)
    .values(links.map((l) => ({ documentId, targetType: l.type, targetId: l.id })));
}

export async function writeShares(db: Database | Tx, documentId: number, userIds: number[]) {
  await db.delete(documentShares).where(eq(documentShares.documentId, documentId));
  const unique = [...new Set(userIds)];
  if (unique.length) {
    await db.insert(documentShares).values(unique.map((userId) => ({ documentId, userId })));
  }
}

/**
 * Registra o estado atual como versão (RN-093). Gravações seguidas do mesmo
 * usuário em até 10 minutos atualizam a última versão em vez de criar outra;
 * só as 50 mais recentes ficam.
 */
export async function snapshotDocument(
  db: Database | Tx,
  doc: { id: number; title: string; content: string; session: SessionInfo | null },
  userId: number,
  opts: { force?: boolean; now?: Date } = {},
): Promise<void> {
  const now = opts.now ?? new Date();
  const last = await db.query.documentVersions.findFirst({
    where: eq(documentVersions.documentId, doc.id),
    orderBy: desc(documentVersions.n),
  });
  const values = { title: doc.title, content: doc.content, session: doc.session };
  if (
    !opts.force &&
    last &&
    last.userId === userId &&
    now.getTime() - last.updatedAt.getTime() < VERSION_COALESCE_MS
  ) {
    await db
      .update(documentVersions)
      .set({ ...values, updatedAt: now })
      .where(eq(documentVersions.id, last.id));
    return;
  }
  const n = (last?.n ?? 0) + 1;
  await db.insert(documentVersions).values({ documentId: doc.id, n, userId, ...values });
  if (n > MAX_DOCUMENT_VERSIONS) {
    await db
      .delete(documentVersions)
      .where(
        and(
          eq(documentVersions.documentId, doc.id),
          lt(documentVersions.n, n - MAX_DOCUMENT_VERSIONS + 1),
        ),
      );
  }
}

/** Cria um documento com links e primeira versão. Devolve o id. */
export async function insertDocument(
  db: Database | Tx,
  input: {
    campaignId: number;
    ownerId: number;
    kind: DocumentRow['kind'];
    title: string;
    folder: string;
    content: string;
    visibility: DocumentRow['visibility'];
    session: SessionInfo | null;
    sharedWith: number[];
  },
): Promise<number> {
  const { sharedWith, ...values } = input;
  const last = await db.query.documents.findFirst({
    where: and(eq(documents.campaignId, input.campaignId), eq(documents.folder, input.folder)),
    orderBy: desc(documents.sort),
  });
  const [res] = await db.insert(documents).values({ ...values, sort: (last?.sort ?? -1) + 1 });
  const id = res.insertId;
  await writeShares(db, id, input.visibility === 'users' ? sharedWith : []);
  await writeLinks(db, id, input.content);
  await snapshotDocument(
    db,
    { id, title: input.title, content: input.content, session: input.session },
    input.ownerId,
  );
  return id;
}

/** Documentos visíveis associados a um ator, token, cena ou documento. */
export async function notesFor(
  db: Database,
  campaignId: number,
  target: { type: 'actor' | 'scene' | 'token' | 'doc'; id: number },
  viewer: Viewer,
): Promise<DocumentRow[]> {
  const links = await db
    .select({ id: documentLinks.documentId })
    .from(documentLinks)
    .where(and(eq(documentLinks.targetType, target.type), eq(documentLinks.targetId, target.id)));
  if (links.length === 0) return [];
  const rows = await db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.campaignId, campaignId),
        inArray(
          documents.id,
          links.map((l) => l.id),
        ),
      ),
    )
    .orderBy(asc(documents.title));
  const shares = await sharesOf(
    db,
    rows.map((r) => r.id),
  );
  return rows.filter((r) => canSeeDocument(r, shares.get(r.id) ?? [], viewer));
}
