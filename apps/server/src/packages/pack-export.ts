/**
 * Compartilhar conteúdo (M8): um compêndio da campanha ou da biblioteca
 * pessoal vira um zip de pacote de conteúdo (`pack.json` + `images/`), pronto
 * para enviar a outro servidor ou publicar num catálogo.
 */
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  CORE_VERSION,
  parseVersion,
  type EntryContent,
  type ExportPackSchema,
} from '@vttrpg/shared';
import type { z } from 'zod';
import type { AppContext } from '../context.js';
import { assets, compendiumEntries, compendiums } from '../db/schema.js';
import { badRequest, notFound } from '../http/errors.js';
import { PackRegistry } from '../packs/registry.js';
import { requireGm } from '../services/membership.js';
import { zipPackage, type PackageFiles } from './format.js';

const IMAGE_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};
const MAX_IMAGES_BYTES = 40 * 1024 * 1024;

export interface ExportedPack {
  zip: Buffer;
  fileName: string;
  entries: number;
  skipped: number;
  images: number;
}

/** Chave estável de uma entrada exportada: nome legível + id da entrada. */
export function entryKey(name: string, id: number): string {
  const slug = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
  return slug ? `${slug}-${id}` : `entrada-${id}`;
}

/** Faixa de sistema aceita: desta versão até a próxima major (0.x: até 1.0.0). */
export function systemRange(version: string): string {
  const v = parseVersion(version);
  return v ? `>=${version} <${v[0] + 1}.0.0` : `>=${version}`;
}

export async function exportCompendiumAsPack(
  ctx: AppContext,
  userId: number,
  compendiumId: number,
  input: z.output<typeof ExportPackSchema>,
): Promise<ExportedPack> {
  const row = await ctx.db.query.compendiums.findFirst({
    where: eq(compendiums.id, compendiumId),
  });
  if (!row) throw notFound('Compêndio não encontrado');
  let systemVersion: string | null = null;
  if (row.scope === 'campaign') {
    const { campaign } = await requireGm(ctx.db, row.campaignId!, userId);
    if (row.systemId === campaign.systemId) systemVersion = campaign.systemVersion;
  } else if (row.ownerId !== userId) {
    throw notFound('Compêndio não encontrado');
  }
  if (row.systemId) {
    systemVersion ??= ctx.systems.usable(row.systemId)?.version ?? null;
    if (!systemVersion) throw badRequest(`O sistema '${row.systemId}' não está disponível`);
  }

  const rows = await ctx.db
    .select()
    .from(compendiumEntries)
    .where(eq(compendiumEntries.compendiumId, row.id))
    .orderBy(asc(compendiumEntries.folder), asc(compendiumEntries.name), asc(compendiumEntries.id));

  const imageIds = [...new Set(rows.map((r) => r.imageAssetId).filter((x) => x !== null))];
  const imageRows = imageIds.length
    ? await ctx.db
        .select()
        .from(assets)
        .where(and(inArray(assets.id, imageIds)))
    : [];
  const files: PackageFiles = new Map();
  const imageOf = new Map<number, string>();
  let imageBytes = 0;
  for (const a of imageRows) {
    const ext = IMAGE_EXT[a.mime];
    if (!ext) continue;
    const obj = await ctx.storage.get(a.storageKey);
    if (!obj) continue;
    const chunks: Buffer[] = [];
    for await (const c of obj.body)
      chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array));
    const buf = Buffer.concat(chunks);
    imageBytes += buf.length;
    if (imageBytes > MAX_IMAGES_BYTES) throw badRequest('Imagens demais para um pacote');
    const file = `img-${a.id}.${ext}`;
    files.set(`images/${file}`, buf);
    imageOf.set(a.id, file);
  }

  let skipped = 0;
  const entries: Record<string, unknown>[] = [];
  for (const r of rows) {
    const content = r.content as EntryContent;
    // Pacote sem sistema só aceita documentos (RN-081).
    if (!row.systemId && content.kind !== 'document') {
      skipped++;
      continue;
    }
    const image = r.imageAssetId ? imageOf.get(r.imageAssetId) : undefined;
    entries.push({
      key: entryKey(r.name, r.id),
      name: r.name,
      ...(r.folder ? { folder: r.folder } : {}),
      ...(image ? { image } : {}),
      ...content,
    });
  }
  if (!entries.length) throw badRequest('O compêndio não tem entradas para exportar');

  const manifest = {
    id: input.id,
    name: input.name,
    ...(input.description ? { description: input.description } : {}),
    version: input.version,
    minPlatformVersion: CORE_VERSION,
    license: input.license,
    ...(input.attribution ? { attribution: input.attribution } : {}),
    authors: input.authors,
    ...(row.systemId ? { system: { id: row.systemId, version: systemRange(systemVersion!) } } : {}),
    dependencies: [],
    entries,
  };
  const raw = JSON.stringify(manifest, null, 2);
  // Confere com as mesmas regras de quem vai instalar.
  const inspected = PackRegistry.inspect(input.id, '/nonexistent', raw, ctx.systems);
  const bad = [...inspected.entries.values()].filter((e) => e.error);
  if (inspected.status === 'invalid' || bad.length) {
    throw badRequest('O pacote gerado não passou na verificação', {
      errors: [...inspected.errors, ...bad.slice(0, 10).map((e) => `${e.name}: ${e.error}`)],
    });
  }
  files.set('pack.json', Buffer.from(raw + '\n'));
  return {
    zip: zipPackage(files),
    fileName: `${input.id}-${input.version}.zip`,
    entries: entries.length,
    skipped,
    images: imageOf.size,
  };
}
