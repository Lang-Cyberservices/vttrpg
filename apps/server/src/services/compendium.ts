/**
 * Compêndios (RN-080..083): uma interface única para três fontes — pacotes em
 * disco (só leitura), compêndios da campanha e a biblioteca pessoal — com
 * importação para a campanha, "salvar no compêndio" e atualização a partir da
 * origem, sempre com confirmação.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  canSeeField,
  defaultSheetValues,
  localize,
  parseSourceId,
  validateEntryContent,
  type CompendiumSourceDto,
  type EntryContent,
  type EntryDto,
  type EntryKind,
  type EntrySummaryDto,
  type EntryTarget,
  type FieldDef,
  type OwnershipLevel,
  type SheetValues,
  type SourceRef,
} from '@vttrpg/shared';
import type { AppContext } from '../context.js';
import { activeModuleIds } from './modules.js';
import type { Database } from '../db/client.js';
import { actors, compendiumEntries, compendiums, items } from '../db/schema.js';
import { assetUrl } from '../http/asset-routes.js';
import { badRequest, forbidden, notFound } from '../http/errors.js';
import { contentHash, type InstalledPack } from '../packs/registry.js';
import type { Session } from '../realtime/kit.js';
import { copyAsset, detectImage, storeImage } from './assets.js';
import { insertDocument } from './journal.js';
import type { CampaignSystem } from './systems.js';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
export type CompendiumRow = typeof compendiums.$inferSelect;
export type CompendiumEntryRow = typeof compendiumEntries.$inferSelect;

export type Need = 'read' | 'import' | 'write';

export interface ResolvedSource {
  source: string;
  kind: 'pack' | 'campaign' | 'user';
  label: string;
  pack: InstalledPack | null;
  row: CompendiumRow | null;
}

export interface LoadedEntry {
  key: string;
  name: string;
  folder: string | null;
  content: EntryContent;
  hash: string;
  error: string | null;
  version: number | null;
  image: { file: string } | { assetId: number } | null;
}

export const packImageUrl = (packId: string, file: string) =>
  `/api/packs/${packId}/images/${encodeURIComponent(file)}`;

/**
 * Confere o acesso a uma fonte. Pacotes: só o mestre, e só os do sistema da
 * campanha (ou independentes). Compêndio da campanha: o mestre; jogadores leem
 * se estiver visível. Biblioteca: só o dono, e só o mestre importa na campanha.
 */
export async function resolveSource(
  ctx: AppContext,
  s: Session,
  source: string,
  need: Need,
): Promise<ResolvedSource> {
  const parsed = parseSourceId(source);
  if (!parsed) throw badRequest('Fonte inválida');
  const gm = s.role === 'gm';
  if (parsed.kind === 'pack') {
    const pack = ctx.packs.usableFor(
      parsed.id,
      s.campaign.systemId,
      await activeModuleIds(ctx, s.campaign),
    );
    if (!pack || !gm) throw notFound('Compêndio não encontrado');
    if (need === 'write') throw forbidden('Pacotes instalados são somente leitura');
    return { source, kind: 'pack', label: localize(pack.manifest!.name), pack, row: null };
  }
  const row = await ctx.db.query.compendiums.findFirst({ where: eq(compendiums.id, parsed.id) });
  if (!row) throw notFound('Compêndio não encontrado');
  if (row.scope === 'campaign') {
    if (row.campaignId !== s.campaign.id) throw notFound('Compêndio não encontrado');
    if (!gm && (need !== 'read' || !row.playerVisible)) {
      if (row.playerVisible) throw forbidden('Apenas o mestre');
      throw notFound('Compêndio não encontrado');
    }
  } else {
    if (row.ownerId !== s.userId) throw notFound('Compêndio não encontrado');
    if (need === 'import' && !gm) throw forbidden('Só o mestre importa para a campanha');
  }
  return { source, kind: row.scope, label: row.name, pack: null, row };
}

const emptyCounts = (): Record<EntryKind, number> => ({ actor: 0, item: 0, document: 0 });

/** Fontes que a pessoa vê nesta campanha. */
export async function listSources(ctx: AppContext, s: Session): Promise<CompendiumSourceDto[]> {
  const gm = s.role === 'gm';
  const out: CompendiumSourceDto[] = [];
  if (gm) {
    const modules = await activeModuleIds(ctx, s.campaign);
    for (const p of ctx.packs.list()) {
      const m = p.manifest;
      if (m?.system && m.system.id !== s.campaign.systemId) continue;
      if (p.moduleId && !modules.has(p.moduleId)) continue;
      const counts = emptyCounts();
      for (const e of p.entries.values()) counts[e.content.kind]++;
      out.push({
        source: `pack:${p.id}`,
        kind: 'pack',
        name: m?.name ?? p.id,
        description: m?.description ?? null,
        systemId: m?.system?.id ?? null,
        version: m?.version ?? '',
        license: m?.license ?? null,
        attribution: m?.attribution ?? null,
        authors: m?.authors ?? [],
        editable: false,
        playerVisible: null,
        counts,
        errors: p.errors,
      });
    }
  }
  const rows = await ctx.db
    .select()
    .from(compendiums)
    .where(
      sql`(${compendiums.scope} = 'campaign' AND ${compendiums.campaignId} = ${s.campaign.id}) OR (${compendiums.scope} = 'user' AND ${compendiums.ownerId} = ${s.userId})`,
    )
    .orderBy(asc(compendiums.scope), asc(compendiums.name));
  const visible = rows.filter((r) => r.scope === 'user' || gm || r.playerVisible);
  const counts = new Map<number, Record<EntryKind, number>>();
  if (visible.length) {
    const grouped = await ctx.db
      .select({
        id: compendiumEntries.compendiumId,
        kind: compendiumEntries.kind,
        n: sql<number>`COUNT(*)`,
      })
      .from(compendiumEntries)
      .where(
        inArray(
          compendiumEntries.compendiumId,
          visible.map((r) => r.id),
        ),
      )
      .groupBy(compendiumEntries.compendiumId, compendiumEntries.kind);
    for (const g of grouped) {
      const c = counts.get(g.id) ?? emptyCounts();
      c[g.kind] = Number(g.n);
      counts.set(g.id, c);
    }
  }
  for (const r of visible) {
    out.push({
      source: `compendium:${r.id}`,
      kind: r.scope,
      name: r.name,
      description: r.description || null,
      systemId: r.systemId,
      version: r.version,
      license: null,
      attribution: null,
      authors: [],
      editable: r.scope === 'user' || gm,
      playerVisible: r.scope === 'campaign' ? r.playerVisible : null,
      counts: counts.get(r.id) ?? emptyCounts(),
      errors: [],
    });
  }
  return out;
}

function fromRow(row: CompendiumEntryRow): LoadedEntry {
  return {
    key: String(row.id),
    name: row.name,
    folder: row.folder,
    content: row.content,
    hash: row.contentHash,
    error: null,
    version: row.version,
    image: row.imageAssetId ? { assetId: row.imageAssetId } : null,
  };
}

/** Entradas de uma fonte; `keys` restringe a estas chaves. */
export async function loadEntries(
  ctx: AppContext,
  r: ResolvedSource,
  filter: { keys?: string[]; kind?: EntryKind; type?: string; q?: string } = {},
): Promise<LoadedEntry[]> {
  const q = filter.q?.toLowerCase();
  const keep = (e: { kind: EntryKind; type: string | null; name: string }) =>
    (!filter.kind || e.kind === filter.kind) &&
    (!filter.type || e.type === filter.type) &&
    (!q || e.name.toLowerCase().includes(q));
  if (r.pack) {
    const list = filter.keys
      ? filter.keys.map((k) => r.pack!.entries.get(k)).filter((e) => e !== undefined)
      : [...r.pack.entries.values()];
    return list
      .map((e): LoadedEntry => ({
        key: e.key,
        name: e.name,
        folder: e.folder,
        content: e.content,
        hash: e.hash,
        error: e.error,
        version: null,
        image: e.image ? { file: e.image } : null,
      }))
      .filter((e) => keep({ kind: e.content.kind, type: typeOf(e.content), name: e.name }));
  }
  const ids = filter.keys?.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  if (ids && ids.length === 0) return [];
  const rows = await ctx.db
    .select()
    .from(compendiumEntries)
    .where(
      and(
        eq(compendiumEntries.compendiumId, r.row!.id),
        ids ? inArray(compendiumEntries.id, ids) : undefined,
      ),
    )
    .orderBy(asc(compendiumEntries.folder), asc(compendiumEntries.name), asc(compendiumEntries.id));
  return rows
    .map(fromRow)
    .filter((e) => keep({ kind: e.content.kind, type: typeOf(e.content), name: e.name }));
}

const typeOf = (c: EntryContent) => (c.kind === 'document' ? null : c.type);

function imageUrlOf(r: ResolvedSource, e: LoadedEntry): string | null {
  if (!e.image) return null;
  if ('file' in e.image) return packImageUrl(r.pack!.id, e.image.file);
  return assetUrl(e.image.assetId);
}

export function toEntrySummary(r: ResolvedSource, e: LoadedEntry): EntrySummaryDto {
  return {
    source: r.source,
    key: e.key,
    kind: e.content.kind,
    type: typeOf(e.content),
    name: e.name,
    folder: e.folder,
    imageUrl: imageUrlOf(r, e),
    error: e.error,
  };
}

/** Remove campos só do mestre (compêndio da campanha visível para jogadores). */
function forPlayer(content: EntryContent, target: EntryTarget): EntryContent {
  const strip = (
    fields: { key: string; visibility: FieldDef['visibility'] }[],
    data: SheetValues,
  ) =>
    Object.fromEntries(
      Object.entries(data).filter(([path]) => {
        const f = fields.find((x) => x.key === path.split('.')[0]);
        return f && f.visibility !== 'gm';
      }),
    );
  if (content.kind === 'document') return content;
  const itemFields = (type: string) => target.itemTypes.find((t) => t.id === type)?.fields ?? [];
  if (content.kind === 'item')
    return { ...content, data: strip(itemFields(content.type), content.data) };
  const at = target.actorTypes.find((t) => t.id === content.type);
  return {
    ...content,
    data: strip(at?.fields ?? [], content.data),
    items: content.items.map((i) => ({ ...i, data: strip(itemFields(i.type), i.data) })),
  };
}

export function toEntryDto(
  r: ResolvedSource,
  e: LoadedEntry,
  s: Session,
  system: CampaignSystem,
): EntryDto {
  const hide = s.role !== 'gm' && r.kind === 'campaign';
  return {
    ...toEntrySummary(r, e),
    content: hide ? forPlayer(e.content, targetOf(system)) : e.content,
    hash: e.hash,
    version: e.version,
  };
}

export function targetOf(system: CampaignSystem): EntryTarget {
  return { actorTypes: system.state.actorTypes, itemTypes: system.state.itemTypes };
}

export function refOf(r: ResolvedSource, key: string): string {
  return `${r.source}/${key}`;
}

/** Copia a imagem de uma entrada para a campanha; null se não houver. */
async function importImage(
  ctx: AppContext,
  db: Database | Tx,
  r: ResolvedSource,
  e: LoadedEntry,
  s: Session,
): Promise<number | null> {
  if (!e.image) return null;
  if ('assetId' in e.image) {
    return copyAsset(ctx, db as Database, e.image.assetId, {
      campaignId: s.campaign.id,
      ownerId: s.userId,
    });
  }
  let buffer: Buffer;
  try {
    buffer = await readFile(join(r.pack!.dir, 'images', e.image.file));
  } catch {
    return null;
  }
  const image = detectImage(buffer);
  if (!image) return null;
  const row = await storeImage(ctx, db as Database, {
    campaignId: s.campaign.id,
    ownerId: s.userId,
    name: e.image.file,
    buffer,
    image,
  });
  return row.id;
}

/** Conteúdo conferido contra o sistema da campanha (campos desconhecidos ficam de fora). */
export function checked(e: LoadedEntry, system: CampaignSystem): EntryContent {
  if (e.error) throw badRequest(`'${e.name}': ${e.error}`);
  const res = validateEntryContent(e.content, targetOf(system), { dropUnknown: true });
  if (res.error !== null) throw badRequest(`'${e.name}': ${res.error}`);
  return res.content;
}

/** Cria um ator da campanha a partir de uma entrada. Devolve o id. */
export async function importActor(
  ctx: AppContext,
  tx: Tx,
  s: Session,
  system: CampaignSystem,
  r: ResolvedSource,
  e: LoadedEntry,
): Promise<number> {
  const content = checked(e, system);
  if (content.kind !== 'actor') throw badRequest(`'${e.name}' não é um ator`);
  const type = system.actorType(content.type)!;
  const imageAssetId = await importImage(ctx, tx, r, e, s);
  const source: SourceRef = {
    ref: refOf(r, e.key),
    hash: e.hash,
    label: r.label,
    importedAt: new Date().toISOString(),
  };
  const [res] = await tx.insert(actors).values({
    campaignId: s.campaign.id,
    name: e.name,
    type: type.id,
    imageAssetId,
    defaultOwnership: type.defaultOwnership,
    data: { ...defaultSheetValues({ fields: type.fields }), ...content.data },
    source,
    createdBy: s.userId,
  });
  const actorId = res.insertId;
  if (content.items.length) {
    await tx.insert(items).values(
      content.items.map((i, sort) => ({
        campaignId: s.campaign.id,
        actorId,
        type: i.type,
        name: i.name,
        data: i.data,
        quantity: i.quantity,
        slot: i.slot,
        sort,
      })),
    );
  }
  return actorId;
}

/** Cria um item no inventário de um ator a partir de uma entrada. */
export async function importItem(
  ctx: AppContext,
  tx: Tx,
  s: Session,
  system: CampaignSystem,
  r: ResolvedSource,
  e: LoadedEntry,
  actor: { id: number; type: string },
  sort: number,
): Promise<number> {
  const content = checked(e, system);
  if (content.kind !== 'item') throw badRequest(`'${e.name}' não é um item`);
  const type = system.state.itemTypes.find((t) => t.id === content.type)!;
  if (type.actorTypes.length && !type.actorTypes.includes(actor.type)) {
    throw badRequest(`'${e.name}' não serve para este tipo de ator`);
  }
  const imageAssetId = await importImage(ctx, tx, r, e, s);
  const [res] = await tx.insert(items).values({
    campaignId: s.campaign.id,
    actorId: actor.id,
    type: type.id,
    name: e.name,
    imageAssetId,
    data: content.data,
    quantity: type.stackable ? content.quantity : Math.min(content.quantity, 1),
    sort,
    source: {
      ref: refOf(r, e.key),
      hash: e.hash,
      label: r.label,
      importedAt: new Date().toISOString(),
    },
  });
  return res.insertId;
}

export async function importDocument(tx: Tx, s: Session, e: LoadedEntry): Promise<number> {
  if (e.content.kind !== 'document') throw badRequest(`'${e.name}' não é um documento`);
  return insertDocument(tx, {
    campaignId: s.campaign.id,
    ownerId: s.userId,
    kind: 'page',
    title: e.name.slice(0, 150),
    folder: (e.folder ?? '').slice(0, 60),
    content: e.content.content,
    visibility: 'gm',
    session: null,
    sharedWith: [],
  });
}

/** Ator da campanha importado desta origem (o mais antigo), se houver. */
export async function actorFromRef(
  db: Database,
  campaignId: number,
  ref: string,
): Promise<number | null> {
  const row = await db
    .select({ id: actors.id })
    .from(actors)
    .where(
      and(
        eq(actors.campaignId, campaignId),
        sql`JSON_UNQUOTE(JSON_EXTRACT(${actors.source}, '$.ref')) = ${ref}`,
      ),
    )
    .orderBy(asc(actors.id))
    .limit(1);
  return row[0]?.id ?? null;
}

/** Valores da ficha que quem salva pode ver (jogadores não levam campos ocultos). */
export function visibleValues(
  fields: FieldDef[],
  data: SheetValues,
  level: OwnershipLevel,
  isGm: boolean,
): SheetValues {
  if (isGm) return { ...data };
  return Object.fromEntries(
    Object.entries(data).filter(([path]) => {
      const f = fields.find((x) => x.key === path.split('.')[0]);
      return f && canSeeField(f.visibility, level, false);
    }),
  );
}

/** Diferença entre a ficha atual e a entrada de origem (o que atualizar substituiria). */
export function diffWithSource(
  actor: { name: string; data: SheetValues },
  actorItems: {
    type: string;
    name: string;
    data: SheetValues;
    quantity: number;
    slot: string | null;
  }[],
  content: EntryContent,
  name: string,
): string[] {
  if (content.kind !== 'actor') return [];
  const changed: string[] = [];
  if (actor.name !== name) changed.push('@name');
  for (const [path, value] of Object.entries(content.data)) {
    if (actor.data[path] !== value) changed.push(path);
  }
  const norm = (list: typeof actorItems) =>
    JSON.stringify(
      list
        .map((i) => [i.type, i.name, i.quantity, i.slot, Object.entries(i.data).sort()])
        .sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
    );
  if (norm(actorItems) !== norm(content.items)) changed.push('@items');
  return changed;
}

export { contentHash };
