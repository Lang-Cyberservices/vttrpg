/**
 * Diário da campanha (RN-090..094). Documentos só saem do servidor para quem
 * pode vê-los; cada mudança é reenviada por espectador.
 */
import { and, asc, desc, eq } from 'drizzle-orm';
import {
  CreateDocumentSchema,
  DocumentIdSchema,
  DocumentVersionSchema,
  RestoreDocumentSchema,
  UpdateDocumentSchema,
  LINK_TARGETS,
  type DocumentDto,
  type DocumentNoteDto,
  type DocumentSummaryDto,
  type DocumentVersionDto,
  type Viewer,
} from '@vttrpg/shared';
import { z } from 'zod';
import { campaignMembers, documentVersions, documents } from '../db/schema.js';
import { badRequest, conflict, forbidden, notFound } from '../http/errors.js';
import type { CampaignRow } from '../services/membership.js';
import {
  canEditDocument,
  canSeeDocument,
  insertDocument,
  notesFor,
  sharesOf,
  snapshotDocument,
  toDocumentDto,
  toDocumentSummary,
  writeLinks,
  writeShares,
  type DocumentRow,
} from '../services/journal.js';
import { campaignViewers } from './emit.js';
import { handle, type Kit, type Session } from './kit.js';
import type { IoSocket } from './types.js';

const viewerOf = (s: Session): Viewer => ({ userId: s.userId, role: s.role });

/** Reenvia um documento a cada pessoa conectada: o resumo a quem vê, a remoção aos outros. */
export async function emitDocument(
  kit: Kit,
  campaign: Pick<CampaignRow, 'id'>,
  documentId: number,
): Promise<void> {
  const doc = await kit.ctx.db.query.documents.findFirst({ where: eq(documents.id, documentId) });
  const shares = doc ? ((await sharesOf(kit.ctx.db, [doc.id])).get(doc.id) ?? []) : [];
  for (const { viewer, socketIds } of await campaignViewers(kit, campaign.id)) {
    const to = kit.io.to(socketIds);
    if (doc && canSeeDocument(doc, shares, viewer)) {
      to.emit('document:changed', { document: toDocumentSummary(doc, shares, viewer) });
    } else {
      to.emit('document:removed', { id: documentId });
    }
  }
}

export function registerJournalHandlers(kit: Kit, socket: IoSocket): void {
  const { ctx } = kit;
  const read = { needsCampaign: true } as const;
  const write = { needsCampaign: true, write: true } as const;

  async function loadDoc(s: Session, id: number): Promise<{ doc: DocumentRow; shares: number[] }> {
    const doc = await ctx.db.query.documents.findFirst({
      where: and(eq(documents.id, id), eq(documents.campaignId, s.campaign.id)),
    });
    const shares = doc ? ((await sharesOf(ctx.db, [doc.id])).get(doc.id) ?? []) : [];
    if (!doc || !canSeeDocument(doc, shares, viewerOf(s))) {
      throw notFound('Documento não encontrado');
    }
    return { doc, shares };
  }

  /** Compartilhar só com quem participa da campanha. */
  async function assertMembers(s: Session, userIds: number[]): Promise<void> {
    if (userIds.length === 0) return;
    const rows = await ctx.db
      .select({ userId: campaignMembers.userId })
      .from(campaignMembers)
      .where(eq(campaignMembers.campaignId, s.campaign.id));
    const members = new Set(rows.map((r) => r.userId));
    if (userIds.some((u) => !members.has(u))) {
      throw badRequest('Compartilhe só com participantes da campanha');
    }
  }

  handle(kit, socket, 'document:list', z.object({}), read, async (_i, s) => {
    const rows = await ctx.db
      .select()
      .from(documents)
      .where(eq(documents.campaignId, s.campaign.id))
      .orderBy(asc(documents.folder), asc(documents.sort), asc(documents.id));
    const shares = await sharesOf(
      ctx.db,
      rows.map((r) => r.id),
    );
    const viewer = viewerOf(s);
    return rows
      .filter((r) => canSeeDocument(r, shares.get(r.id) ?? [], viewer))
      .map((r): DocumentSummaryDto => toDocumentSummary(r, shares.get(r.id) ?? [], viewer));
  });

  handle(kit, socket, 'document:get', DocumentIdSchema, read, async (input, s) => {
    const { doc, shares } = await loadDoc(s, input.id);
    return toDocumentDto(doc, shares, viewerOf(s));
  });

  handle(kit, socket, 'document:create', CreateDocumentSchema, write, async (input, s) => {
    if (s.role === 'observer') throw forbidden('Observadores não criam documentos');
    await assertMembers(s, input.sharedWith);
    const id = await ctx.db.transaction((tx) =>
      insertDocument(tx, {
        campaignId: s.campaign.id,
        ownerId: s.userId,
        kind: input.kind,
        title: input.title,
        folder: input.folder,
        content: input.content,
        visibility: input.visibility,
        session: input.kind === 'session' ? (input.session ?? emptySession()) : null,
        sharedWith: input.sharedWith,
      }),
    );
    await emitDocument(kit, s.campaign, id);
    const { doc, shares } = await loadDoc(s, id);
    return toDocumentDto(doc, shares, viewerOf(s));
  });

  handle(
    kit,
    socket,
    'document:update',
    UpdateDocumentSchema,
    write,
    async (input, s): Promise<DocumentDto> => {
      const { doc, shares } = await loadDoc(s, input.id);
      const viewer = viewerOf(s);
      if (!canEditDocument(doc, viewer)) throw forbidden('Você não pode editar este documento');
      if (doc.version !== input.version) {
        throw conflict('Documento alterado por outra pessoa', {
          current: toDocumentDto(doc, shares, viewer),
        });
      }
      const p = input.patch;
      if (Object.keys(p).length === 0) throw badRequest('Nada para alterar');
      if (p.sharedWith) await assertMembers(s, p.sharedWith);
      const visibility = p.visibility ?? doc.visibility;
      const next = {
        title: p.title ?? doc.title,
        content: p.content ?? doc.content,
        session: doc.kind === 'session' ? (p.session ?? doc.session ?? emptySession()) : null,
      };
      await ctx.db.transaction(async (tx) => {
        const [res] = await tx
          .update(documents)
          .set({
            ...next,
            folder: p.folder ?? doc.folder,
            visibility,
            sort: p.sort ?? doc.sort,
            version: doc.version + 1,
          })
          .where(and(eq(documents.id, doc.id), eq(documents.version, doc.version)));
        if (res.affectedRows === 0) throw conflict('Documento alterado por outra pessoa');
        if (p.sharedWith || p.visibility) {
          await writeShares(tx, doc.id, visibility === 'users' ? (p.sharedWith ?? shares) : []);
        }
        if (p.content !== undefined) await writeLinks(tx, doc.id, next.content);
        if (p.title !== undefined || p.content !== undefined || p.session !== undefined) {
          await snapshotDocument(tx, { id: doc.id, ...next }, s.userId);
        }
      });
      await emitDocument(kit, s.campaign, doc.id);
      const after = await loadDoc(s, doc.id).catch(() => null);
      if (!after) throw notFound('Documento não encontrado');
      return toDocumentDto(after.doc, after.shares, viewer);
    },
  );

  handle(kit, socket, 'document:delete', DocumentIdSchema, write, async (input, s) => {
    const { doc } = await loadDoc(s, input.id);
    if (!canEditDocument(doc, viewerOf(s))) throw forbidden('Você não pode apagar este documento');
    await ctx.db.delete(documents).where(eq(documents.id, doc.id));
    await emitDocument(kit, s.campaign, doc.id);
    return { id: doc.id };
  });

  handle(kit, socket, 'document:versions', DocumentIdSchema, read, async (input, s) => {
    const { doc } = await loadDoc(s, input.id);
    const rows = await ctx.db
      .select({
        id: documentVersions.id,
        n: documentVersions.n,
        title: documentVersions.title,
        userId: documentVersions.userId,
        updatedAt: documentVersions.updatedAt,
      })
      .from(documentVersions)
      .where(eq(documentVersions.documentId, doc.id))
      .orderBy(desc(documentVersions.n));
    return rows.map((r): DocumentVersionDto => ({
      id: r.id,
      n: r.n,
      title: r.title,
      userId: r.userId,
      createdAt: r.updatedAt.toISOString(),
    }));
  });

  handle(kit, socket, 'document:version', DocumentVersionSchema, read, async (input, s) => {
    const { doc } = await loadDoc(s, input.id);
    const v = await ctx.db.query.documentVersions.findFirst({
      where: and(eq(documentVersions.id, input.versionId), eq(documentVersions.documentId, doc.id)),
    });
    if (!v) throw notFound('Versão não encontrada');
    return { id: v.id, n: v.n, title: v.title, content: v.content, session: v.session ?? null };
  });

  handle(kit, socket, 'document:restore', RestoreDocumentSchema, write, async (input, s) => {
    const { doc, shares } = await loadDoc(s, input.id);
    const viewer = viewerOf(s);
    if (!canEditDocument(doc, viewer)) throw forbidden('Você não pode editar este documento');
    if (doc.version !== input.version) {
      throw conflict('Documento alterado por outra pessoa', {
        current: toDocumentDto(doc, shares, viewer),
      });
    }
    const v = await ctx.db.query.documentVersions.findFirst({
      where: and(eq(documentVersions.id, input.versionId), eq(documentVersions.documentId, doc.id)),
    });
    if (!v) throw notFound('Versão não encontrada');
    const next = { title: v.title, content: v.content, session: v.session ?? null };
    await ctx.db.transaction(async (tx) => {
      await tx
        .update(documents)
        .set({ ...next, version: doc.version + 1 })
        .where(eq(documents.id, doc.id));
      await writeLinks(tx, doc.id, next.content);
      // Restaurar vira uma versão nova; nada do histórico se perde.
      await snapshotDocument(tx, { id: doc.id, ...next }, s.userId, { force: true });
    });
    await emitDocument(kit, s.campaign, doc.id);
    const after = await loadDoc(s, doc.id);
    return toDocumentDto(after.doc, after.shares, viewer);
  });

  handle(
    kit,
    socket,
    'document:notes',
    z.object({ type: z.enum(LINK_TARGETS), id: z.number().int().positive() }),
    read,
    async (input, s) =>
      (await notesFor(ctx.db, s.campaign.id, input, viewerOf(s))).map((d): DocumentNoteDto => ({
        id: d.id,
        title: d.title,
        kind: d.kind,
      })),
  );
}

function emptySession() {
  return { date: '', participants: [], events: '', rewards: '', pending: '' };
}
