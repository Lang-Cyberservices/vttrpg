import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { imageSize } from 'image-size';
import { Id, MAX_ASSET_BYTES, type AssetDto } from '@vttrpg/shared';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { assets } from '../db/schema.js';
import { assertWritable, requireMember } from '../services/membership.js';
import { AppError, badRequest, notFound, parse } from './errors.js';
import { requireUser } from './auth-hook.js';

type AssetRow = typeof assets.$inferSelect;

// O tipo é detectado pelo conteúdo, nunca pelo nome/mime enviado. SVG fica de
// fora de propósito (pode carregar script).
const TYPE_TO_MIME: Record<string, { mime: string; ext: string }> = {
  png: { mime: 'image/png', ext: 'png' },
  jpg: { mime: 'image/jpeg', ext: 'jpg' },
  webp: { mime: 'image/webp', ext: 'webp' },
  gif: { mime: 'image/gif', ext: 'gif' },
};

export const assetUrl = (id: number) => `/api/assets/${id}`;

export const toAssetDto = (a: AssetRow): AssetDto => ({
  id: a.id,
  campaignId: a.campaignId,
  ownerId: a.ownerId,
  name: a.name,
  mime: a.mime,
  size: a.size,
  width: a.width,
  height: a.height,
  url: assetUrl(a.id),
  createdAt: a.createdAt.toISOString(),
});

const Params = z.object({ id: Id });

export function registerAssetRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/campaigns/:id/assets', async (req, reply) => {
    const userId = requireUser(req);
    const { id } = parse(Params, req.params);
    const { campaign } = await requireMember(ctx.db, id, userId);
    assertWritable(campaign);

    const file = await req.file({ limits: { fileSize: MAX_ASSET_BYTES, files: 1 } });
    if (!file) throw badRequest('Envie um arquivo no campo "file"');
    let buffer: Buffer;
    try {
      buffer = await file.toBuffer();
    } catch {
      throw new AppError(413, 'too_large', `Arquivo maior que ${MAX_ASSET_BYTES / 1024 / 1024} MB`);
    }

    let info: ReturnType<typeof imageSize>;
    try {
      info = imageSize(buffer);
    } catch {
      throw badRequest('Formato não suportado: use PNG, JPEG, WebP ou GIF');
    }
    const kind = info.type ? TYPE_TO_MIME[info.type] : undefined;
    if (!kind) throw badRequest('Formato não suportado: use PNG, JPEG, WebP ou GIF');

    const storageKey = `campaigns/${id}/${randomUUID()}.${kind.ext}`;
    await ctx.storage.put(storageKey, buffer, kind.mime);
    const [res] = await ctx.db.insert(assets).values({
      campaignId: id,
      ownerId: userId,
      storageKey,
      name: file.filename.slice(0, 255) || `imagem.${kind.ext}`,
      mime: kind.mime,
      size: buffer.length,
      width: info.width ?? null,
      height: info.height ?? null,
    });
    const row = (await ctx.db.query.assets.findFirst({ where: eq(assets.id, res.insertId) }))!;
    reply.code(201);
    return { asset: toAssetDto(row) };
  });

  // Mestre vê todos os assets da campanha; jogador vê os próprios.
  app.get('/campaigns/:id/assets', async (req) => {
    const userId = requireUser(req);
    const { id } = parse(Params, req.params);
    const { role } = await requireMember(ctx.db, id, userId);
    const where =
      role === 'gm'
        ? eq(assets.campaignId, id)
        : and(eq(assets.campaignId, id), eq(assets.ownerId, userId));
    const rows = await ctx.db.select().from(assets).where(where).orderBy(desc(assets.id));
    return { assets: rows.map(toAssetDto) };
  });

  app.get('/assets/:id', async (req, reply) => {
    const userId = requireUser(req);
    const { id } = parse(Params, req.params);
    const asset = await ctx.db.query.assets.findFirst({ where: eq(assets.id, id) });
    if (!asset) throw notFound();
    await requireMember(ctx.db, asset.campaignId, userId);
    const obj = await ctx.storage.get(asset.storageKey);
    if (!obj) throw notFound();
    reply
      .header('Content-Type', asset.mime)
      .header('Cache-Control', 'private, max-age=86400, immutable')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'");
    if (obj.size !== undefined) reply.header('Content-Length', obj.size);
    return reply.send(obj.body);
  });
}
