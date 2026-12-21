/**
 * Compêndios (RN-080..083) em tempo real: listar fontes e entradas, criar
 * compêndios, salvar e importar, e atualizar um ator a partir da origem.
 */
import { and, eq, sql } from 'drizzle-orm';
import {
  ActorForEntrySchema,
  CompendiumEntriesSchema,
  CompendiumEntrySchema,
  CreateCompendiumSchema,
  IdOnlySchema,
  ImportEntriesSchema,
  SaveEntrySchema,
  SourceStatusSchema,
  UpdateCompendiumSchema,
  UpdateEntrySchema,
  UpdateFromSourceSchema,
  parseSourceId,
  type ChangeDto,
  type EntryContent,
  type ImportResultDto,
  type SourceStatusDto,
} from '@vttrpg/shared';
import { z } from 'zod';
import { actors, compendiumEntries, compendiums, documents, items, tokens } from '../db/schema.js';
import { badRequest, conflict, forbidden, notFound } from '../http/errors.js';
import { actorLevel, loadSheetContext, logChanges } from '../services/actors.js';
import { copyAsset } from '../services/assets.js';
import {
  actorFromRef,
  checked,
  contentHash,
  diffWithSource,
  importActor,
  importDocument,
  importItem,
  listSources,
  loadEntries,
  resolveSource,
  toEntryDto,
  toEntrySummary,
  visibleValues,
  type CompendiumRow,
} from '../services/compendium.js';
import { canSeeDocument, sharesOf } from '../services/journal.js';
import { assertSystemWritable, loadCampaignSystem } from '../services/systems.js';
import { emitActorChange, emitUnlinkedTokens } from './emit.js';
import { emitDocument } from './journal-handlers.js';
import { handle, type Kit, type Session } from './kit.js';
import { rooms, type IoSocket } from './types.js';

/** Avisa quem pode ter a fonte aberta. */
export function emitCompendiumChanged(kit: Kit, row: CompendiumRow, deleted = false): void {
  const room = row.scope === 'campaign' ? rooms.campaign(row.campaignId!) : rooms.user(row.ownerId);
  kit.io.to(room).emit('compendium:changed', { source: `compendium:${row.id}`, deleted });
}

export function registerCompendiumHandlers(kit: Kit, socket: IoSocket): void {
  const { ctx } = kit;
  const read = { needsCampaign: true } as const;
  const write = { needsCampaign: true, write: true } as const;
  const viewerOf = (s: Session) => ({ userId: s.userId, role: s.role });

  async function systemOf(s: Session) {
    const system = await loadCampaignSystem(ctx, s.campaign);
    return system;
  }

  async function ownCompendium(s: Session, id: number): Promise<CompendiumRow> {
    const r = await resolveSource(ctx, s, `compendium:${id}`, 'write');
    return r.row!;
  }

  handle(kit, socket, 'compendium:list', z.object({}), read, (_i, s) => listSources(ctx, s));

  handle(kit, socket, 'compendium:entries', CompendiumEntriesSchema, read, async (input, s) => {
    const r = await resolveSource(ctx, s, input.source, 'read');
    const list = await loadEntries(ctx, r, input);
    return {
      total: list.length,
      entries: list
        .slice(input.offset, input.offset + input.limit)
        .map((e) => toEntrySummary(r, e)),
    };
  });

  handle(kit, socket, 'compendium:entry', CompendiumEntrySchema, read, async (input, s) => {
    const r = await resolveSource(ctx, s, input.source, 'read');
    const [e] = await loadEntries(ctx, r, { keys: [input.key] });
    if (!e) throw notFound('Entrada não encontrada');
    return toEntryDto(r, e, s, await systemOf(s));
  });

  handle(kit, socket, 'compendium:create', CreateCompendiumSchema, write, async (input, s) => {
    if (input.scope === 'campaign' && s.role !== 'gm') throw forbidden('Apenas o mestre');
    if (s.role === 'observer') throw forbidden('Observadores não criam compêndios');
    const [res] = await ctx.db.insert(compendiums).values({
      scope: input.scope,
      campaignId: input.scope === 'campaign' ? s.campaign.id : null,
      ownerId: s.userId,
      name: input.name,
      description: input.description,
      systemId: input.systemId === undefined ? s.campaign.systemId : input.systemId,
      playerVisible: input.scope === 'campaign' && input.playerVisible,
    });
    const row = (await ctx.db.query.compendiums.findFirst({
      where: eq(compendiums.id, res.insertId),
    }))!;
    emitCompendiumChanged(kit, row);
    return { source: `compendium:${row.id}` };
  });

  handle(kit, socket, 'compendium:update', UpdateCompendiumSchema, write, async (input, s) => {
    const row = await ownCompendium(s, input.id);
    if (row.version !== input.version) throw conflict('Compêndio alterado por outra pessoa');
    const patch = { ...input.patch };
    if (row.scope === 'user') delete patch.playerVisible;
    await ctx.db
      .update(compendiums)
      .set({ ...patch, version: row.version + 1 })
      .where(eq(compendiums.id, row.id));
    emitCompendiumChanged(kit, row);
    return { id: row.id };
  });

  handle(kit, socket, 'compendium:delete', IdOnlySchema, write, async (input, s) => {
    const row = await ownCompendium(s, input.id);
    await ctx.db.delete(compendiums).where(eq(compendiums.id, row.id));
    emitCompendiumChanged(kit, row, true);
    return { id: row.id };
  });

  // Salvar no compêndio: copia ficha, itens, documento e imagem para a fonte.
  handle(kit, socket, 'entry:save', SaveEntrySchema, write, async (input, s) => {
    const row = await ownCompendium(s, input.compendiumId);
    const gm = s.role === 'gm';
    const viewer = viewerOf(s);
    let content: EntryContent;
    let name: string;
    let imageAssetId: number | null = null;

    if (input.actorId || input.tokenId || input.itemId) {
      const system = await systemOf(s);
      let actorId = input.actorId;
      let token: typeof tokens.$inferSelect | undefined;
      if (input.tokenId) {
        token = await ctx.db.query.tokens.findFirst({ where: eq(tokens.id, input.tokenId) });
        if (!token?.actorId) throw notFound('Token sem ator');
        actorId = token.actorId;
      }
      let item: typeof items.$inferSelect | undefined;
      if (input.itemId) {
        item = await ctx.db.query.items.findFirst({
          where: and(eq(items.id, input.itemId), eq(items.campaignId, s.campaign.id)),
        });
        if (!item) throw notFound('Item não encontrado');
        actorId = item.actorId;
      }
      const sc = await loadSheetContext(ctx, s.campaign, [actorId]);
      const actor = sc.actors.get(actorId!);
      const level = actorLevel(sc, actorId!, viewer);
      if (!actor || (!gm && level === 'none')) throw notFound('Ator não encontrado');
      if (!gm && level !== 'owner') throw forbidden('Só donos salvam no compêndio');
      const itemFields = (type: string) =>
        system.state.itemTypes.find((t) => t.id === type)?.fields ?? [];
      if (item) {
        content = {
          kind: 'item',
          type: item.type,
          data: visibleValues(itemFields(item.type), item.data, level, gm),
          quantity: item.quantity,
        };
        name = item.name;
        imageAssetId = item.imageAssetId;
      } else {
        const fields = system.cfgFor(actor.type).fields;
        const base =
          token && !token.actorLink
            ? Object.fromEntries(
                Object.entries({ ...actor.data, ...(token.delta ?? {}) }).filter(
                  ([, v]) => v !== null,
                ),
              )
            : actor.data;
        content = {
          kind: 'actor',
          type: actor.type,
          data: visibleValues(fields, base as typeof actor.data, level, gm),
          items: (sc.items.get(actor.id) ?? []).map((i) => ({
            type: i.type,
            name: i.name,
            data: visibleValues(itemFields(i.type), i.data, level, gm),
            quantity: i.quantity,
            slot: i.slot,
          })),
        };
        name = token?.name || actor.name;
        imageAssetId = actor.imageAssetId;
      }
    } else {
      const doc = await ctx.db.query.documents.findFirst({
        where: eq(documents.id, input.documentId!),
      });
      if (!doc || doc.campaignId !== s.campaign.id) throw notFound('Documento não encontrado');
      const shares = (await sharesOf(ctx.db, [doc.id])).get(doc.id) ?? [];
      if (!canSeeDocument(doc, shares, viewer)) throw notFound('Documento não encontrado');
      content = { kind: 'document', content: doc.content };
      name = doc.title.slice(0, 100);
    }

    // A imagem passa a pertencer à fonte: campanha do compêndio ou biblioteca pessoal.
    const image = imageAssetId
      ? await copyAsset(ctx, ctx.db, imageAssetId, {
          campaignId: row.scope === 'campaign' ? row.campaignId : null,
          ownerId: row.ownerId,
        })
      : null;
    const values = {
      kind: content.kind,
      type: content.kind === 'document' ? null : content.type,
      name,
      imageAssetId: image,
      content,
      contentHash: contentHash(name, content),
    };
    let entryId = input.entryId;
    if (entryId) {
      const [res] = await ctx.db
        .update(compendiumEntries)
        .set({ ...values, version: sql`${compendiumEntries.version} + 1` })
        .where(and(eq(compendiumEntries.id, entryId), eq(compendiumEntries.compendiumId, row.id)));
      if (res.affectedRows === 0) throw notFound('Entrada não encontrada');
    } else {
      const [res] = await ctx.db
        .insert(compendiumEntries)
        .values({ ...values, compendiumId: row.id });
      entryId = res.insertId;
    }
    emitCompendiumChanged(kit, row);
    return { source: `compendium:${row.id}`, key: String(entryId) };
  });

  handle(kit, socket, 'entry:update', UpdateEntrySchema, write, async (input, s) => {
    const entry = await ctx.db.query.compendiumEntries.findFirst({
      where: eq(compendiumEntries.id, input.id),
    });
    if (!entry) throw notFound('Entrada não encontrada');
    const row = await ownCompendium(s, entry.compendiumId);
    if (entry.version !== input.version) throw conflict('Entrada alterada por outra pessoa');
    const name = input.patch.name ?? entry.name;
    await ctx.db
      .update(compendiumEntries)
      .set({
        name,
        folder: input.patch.folder === undefined ? entry.folder : input.patch.folder,
        contentHash: contentHash(name, entry.content),
        version: entry.version + 1,
      })
      .where(eq(compendiumEntries.id, entry.id));
    emitCompendiumChanged(kit, row);
    return { id: entry.id };
  });

  handle(kit, socket, 'entry:delete', IdOnlySchema, write, async (input, s) => {
    const entry = await ctx.db.query.compendiumEntries.findFirst({
      where: eq(compendiumEntries.id, input.id),
    });
    if (!entry) throw notFound('Entrada não encontrada');
    const row = await ownCompendium(s, entry.compendiumId);
    await ctx.db.delete(compendiumEntries).where(eq(compendiumEntries.id, entry.id));
    emitCompendiumChanged(kit, row);
    return { id: entry.id };
  });

  // Importar para a campanha (RN-082): atores com itens, documentos, ou itens num ator.
  handle(
    kit,
    socket,
    'compendium:import',
    ImportEntriesSchema,
    write,
    async (input, s): Promise<ImportResultDto> => {
      if (s.role !== 'gm') throw forbidden('Só o mestre importa para a campanha');
      const r = await resolveSource(ctx, s, input.source, 'import');
      const entries = await loadEntries(ctx, r, { keys: input.keys });
      if (entries.length !== new Set(input.keys).size) throw notFound('Entrada não encontrada');
      const system = await systemOf(s);
      assertSystemWritable(system);
      let target: { id: number; type: string } | null = null;
      if (input.actorId) {
        const a = await ctx.db.query.actors.findFirst({
          where: and(eq(actors.id, input.actorId), eq(actors.campaignId, s.campaign.id)),
        });
        if (!a) throw notFound('Ator não encontrado');
        target = { id: a.id, type: a.type };
      }
      const before = target ? await loadSheetContext(ctx, s.campaign, [target.id]) : null;
      const result: ImportResultDto = { actorIds: [], itemIds: [], documentIds: [] };
      await ctx.db.transaction(async (tx) => {
        let sort = 0;
        if (target) {
          const last = await tx
            .select({ max: sql<number>`COALESCE(MAX(${items.sort}), -1)` })
            .from(items)
            .where(eq(items.actorId, target.id));
          sort = Number(last[0]?.max ?? -1) + 1;
        }
        for (const e of entries) {
          if (e.content.kind === 'actor') {
            result.actorIds.push(await importActor(ctx, tx, s, system, r, e));
          } else if (e.content.kind === 'document') {
            result.documentIds.push(await importDocument(tx, s, e));
          } else {
            if (!target) throw badRequest('Escolha o ator que recebe os itens');
            result.itemIds.push(await importItem(ctx, tx, s, system, r, e, target, sort++));
          }
        }
        if (target && result.itemIds.length) {
          await logChanges(tx, {
            campaignId: s.campaign.id,
            entity: 'actor',
            entityId: target.id,
            userId: s.userId,
            changes: entries
              .filter((e) => e.content.kind === 'item')
              .map((e): ChangeDto => ({ path: '@item', from: null, to: e.name })),
          });
        }
      });
      if (result.actorIds.length || target) {
        const ids = [...result.actorIds, ...(target ? [target.id] : [])];
        const after = await loadSheetContext(ctx, s.campaign, ids);
        for (const id of ids) {
          await emitActorChange(kit, s.campaign.id, id, id === target?.id ? before : null, after);
        }
        if (target) await emitUnlinkedTokens(kit, s.campaign, target.id, after);
      }
      for (const id of result.documentIds) await emitDocument(kit, s.campaign, id);
      return result;
    },
  );

  // Arrastar do compêndio para o mapa (critério da Fase 4): o ator vindo desta
  // origem, importado agora se ainda não existe. O cliente cria o token depois.
  handle(kit, socket, 'compendium:actorFor', ActorForEntrySchema, write, async (input, s) => {
    if (s.role !== 'gm') throw forbidden('Só o mestre importa para a campanha');
    const r = await resolveSource(ctx, s, input.source, 'import');
    const existing = await actorFromRef(ctx.db, s.campaign.id, `${r.source}/${input.key}`);
    if (existing) return { actorId: existing, created: false };
    const [e] = await loadEntries(ctx, r, { keys: [input.key] });
    if (!e) throw notFound('Entrada não encontrada');
    if (e.content.kind !== 'actor') throw badRequest('Só atores vão para o mapa');
    const system = await systemOf(s);
    assertSystemWritable(system);
    const actorId = await ctx.db.transaction((tx) => importActor(ctx, tx, s, system, r, e));
    const after = await loadSheetContext(ctx, s.campaign, [actorId]);
    await emitActorChange(kit, s.campaign.id, actorId, null, after);
    return { actorId, created: true };
  });

  async function sourceState(s: Session, actorId: number) {
    if (s.role !== 'gm') throw forbidden('Apenas o mestre');
    const sc = await loadSheetContext(ctx, s.campaign, [actorId]);
    const actor = sc.actors.get(actorId);
    if (!actor) throw notFound('Ator não encontrado');
    const src = actor.source ?? null;
    if (!src) return { sc, actor, src, entry: null };
    const slash = src.ref.lastIndexOf('/');
    const source = src.ref.slice(0, slash);
    const key = src.ref.slice(slash + 1);
    let entry = null;
    if (parseSourceId(source)) {
      try {
        const r = await resolveSource(ctx, s, source, 'import');
        entry = (await loadEntries(ctx, r, { keys: [key] }))[0] ?? null;
      } catch {
        entry = null;
      }
    }
    return { sc, actor, src, entry };
  }

  handle(kit, socket, 'actor:sourceStatus', SourceStatusSchema, read, async (input, s) => {
    const { sc, actor, src, entry } = await sourceState(s, input.actorId);
    const status: SourceStatusDto = {
      source: src,
      available: !!entry && !entry.error,
      updateAvailable: !!entry && !entry.error && !!src && entry.hash !== src.hash,
      changed: [],
    };
    if (entry && status.updateAvailable) {
      status.changed = diffWithSource(
        actor,
        sc.items.get(actor.id) ?? [],
        entry.content,
        entry.name,
      );
    }
    return status;
  });

  // RN-083: nunca automático; exige confirmação e substitui só o que a origem define.
  handle(kit, socket, 'actor:updateFromSource', UpdateFromSourceSchema, write, async (input, s) => {
    const { sc, actor, src, entry } = await sourceState(s, input.actorId);
    if (!src || !entry || entry.error) throw notFound('Origem indisponível');
    if (actor.version !== input.version) throw conflict('Ator alterado por outra pessoa');
    const system = await systemOf(s);
    assertSystemWritable(system);
    const content = checked(entry, system);
    if (content.kind !== 'actor') throw badRequest('A origem não é mais um ator');
    await ctx.db.transaction(async (tx) => {
      const [res] = await tx
        .update(actors)
        .set({
          name: entry.name,
          // Só o que a origem define é substituído; o resto da ficha fica.
          data: { ...actor.data, ...content.data },
          source: { ...src, hash: entry.hash, importedAt: new Date().toISOString() },
          version: actor.version + 1,
        })
        .where(and(eq(actors.id, actor.id), eq(actors.version, actor.version)));
      if (res.affectedRows === 0) throw conflict('Ator alterado por outra pessoa');
      await tx.delete(items).where(eq(items.actorId, actor.id));
      if (content.items.length) {
        await tx.insert(items).values(
          content.items.map((i, sort) => ({
            campaignId: s.campaign.id,
            actorId: actor.id,
            type: i.type,
            name: i.name,
            data: i.data,
            quantity: i.quantity,
            slot: i.slot,
            sort,
          })),
        );
      }
      await logChanges(tx, {
        campaignId: s.campaign.id,
        entity: 'actor',
        entityId: actor.id,
        userId: s.userId,
        changes: [{ path: '@source', from: null, to: src.label }],
      });
    });
    const after = await loadSheetContext(ctx, s.campaign, [actor.id]);
    await emitActorChange(kit, s.campaign.id, actor.id, sc, after);
    await emitUnlinkedTokens(kit, s.campaign, actor.id, after);
    return { id: actor.id };
  });
}
