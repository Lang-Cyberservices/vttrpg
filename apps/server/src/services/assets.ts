/**
 * Imagens guardadas (mapas, retratos). Usado pelas rotas de upload, pela cópia
 * entre campanha e biblioteca pessoal e pelo import de campanha.
 */
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { eq } from 'drizzle-orm';
import { imageSize } from 'image-size';
import { MAX_ASSET_BYTES } from '@vttrpg/shared';
import type { AppContext } from '../context.js';
import type { Database } from '../db/client.js';
import { assets } from '../db/schema.js';

export type AssetRow = typeof assets.$inferSelect;

// O tipo é detectado pelo conteúdo, nunca pelo nome/mime enviado. SVG fica de
// fora de propósito (pode carregar script).
const TYPE_TO_MIME: Record<string, { mime: string; ext: string }> = {
  png: { mime: 'image/png', ext: 'png' },
  jpg: { mime: 'image/jpeg', ext: 'jpg' },
  webp: { mime: 'image/webp', ext: 'webp' },
  gif: { mime: 'image/gif', ext: 'gif' },
};

export interface DetectedImage {
  mime: string;
  ext: string;
  width: number | null;
  height: number | null;
}

/** Tipo e tamanho de uma imagem aceita; null se não for PNG, JPEG, WebP ou GIF. */
export function detectImage(buffer: Buffer): DetectedImage | null {
  try {
    const info = imageSize(buffer);
    const kind = info.type ? TYPE_TO_MIME[info.type] : undefined;
    return kind ? { ...kind, width: info.width ?? null, height: info.height ?? null } : null;
  } catch {
    return null;
  }
}

/** Grava a imagem no armazenamento e cria a linha. `campaignId` null = biblioteca pessoal. */
export async function storeImage(
  ctx: AppContext,
  db: Database,
  input: {
    campaignId: number | null;
    ownerId: number;
    name: string;
    buffer: Buffer;
    image: DetectedImage;
  },
): Promise<AssetRow> {
  const prefix = input.campaignId ? `campaigns/${input.campaignId}` : `users/${input.ownerId}`;
  const storageKey = `${prefix}/${randomUUID()}.${input.image.ext}`;
  await ctx.storage.put(storageKey, input.buffer, input.image.mime);
  const [res] = await db.insert(assets).values({
    campaignId: input.campaignId,
    ownerId: input.ownerId,
    storageKey,
    name: input.name.slice(0, 255) || `imagem.${input.image.ext}`,
    mime: input.image.mime,
    size: input.buffer.length,
    width: input.image.width,
    height: input.image.height,
  });
  return (await db.query.assets.findFirst({ where: eq(assets.id, res.insertId) }))!;
}

export async function readStream(body: Readable, max = MAX_ASSET_BYTES): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += b.length;
    if (size > max) return null;
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

/** Conteúdo de um asset guardado; null se sumiu do armazenamento. */
export async function readAsset(ctx: AppContext, row: AssetRow): Promise<Buffer | null> {
  const obj = await ctx.storage.get(row.storageKey);
  return obj ? readStream(obj.body) : null;
}

/**
 * Copia um asset para outra campanha ou para a biblioteca pessoal. Devolve o
 * id novo, ou null se o original não existe mais.
 */
export async function copyAsset(
  ctx: AppContext,
  db: Database,
  assetId: number,
  target: { campaignId: number | null; ownerId: number },
): Promise<number | null> {
  const row = await db.query.assets.findFirst({ where: eq(assets.id, assetId) });
  if (!row) return null;
  if (
    row.campaignId === target.campaignId &&
    (row.campaignId !== null || row.ownerId === target.ownerId)
  ) {
    return row.id;
  }
  const buffer = await readAsset(ctx, row);
  const image = buffer ? detectImage(buffer) : null;
  if (!buffer || !image) return null;
  const copy = await storeImage(ctx, db, { ...target, name: row.name, buffer, image });
  return copy.id;
}
