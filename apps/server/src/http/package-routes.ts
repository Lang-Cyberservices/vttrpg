/**
 * Administração de pacotes (M8): o que está instalado, catálogos, envio de
 * zip, instalação, atualização e remoção. Só o administrador da instância.
 */
import { rm } from 'node:fs/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  ExportPackSchema,
  InstallFromCatalogSchema,
  PACKAGE_KINDS,
  SystemIdSchema,
} from '@vttrpg/shared';
import type { AppContext } from '../context.js';
import { users } from '../db/schema.js';
import { catalogList, downloadVersion, findVersion } from '../packages/catalog.js';
import { exportCompendiumAsPack } from '../packages/pack-export.js';
import { requireUser } from './auth-hook.js';
import { AppError, badRequest, forbidden, parse } from './errors.js';

export async function requireAdmin(ctx: AppContext, req: FastifyRequest): Promise<number> {
  const userId = requireUser(req);
  const [u] = await ctx.db
    .select({ isAdmin: users.isAdmin })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!u?.isAdmin) throw forbidden('Só o administrador do servidor');
  return userId;
}

const LocaleQuery = z.object({ locale: z.string().max(10).optional() });
const CatalogQuery = z.object({ refresh: z.enum(['0', '1']).optional() });
const PackageParams = z.object({ kind: z.enum(PACKAGE_KINDS), id: SystemIdSchema });
const RemoveQuery = z.object({ force: z.enum(['0', '1']).optional() });
const CompendiumParams = z.object({ id: z.coerce.number().int().positive() });

export function registerPackageRoutes(app: FastifyInstance, ctx: AppContext): void {
  async function receiveZip(req: FastifyRequest): Promise<Buffer> {
    const max = ctx.config.PACKAGE_MAX_BYTES;
    const file = await req.file({ limits: { fileSize: max, files: 1 } });
    if (!file) throw badRequest('Envie o zip no campo "file"');
    const buf = await file.toBuffer().catch(() => {
      throw new AppError(413, 'too_large', 'Pacote maior que o permitido');
    });
    if (file.file.truncated) throw new AppError(413, 'too_large', 'Pacote maior que o permitido');
    return buf;
  }

  app.get('/admin/packages', async (req) => {
    await requireAdmin(ctx, req);
    const { locale } = parse(LocaleQuery, req.query);
    return {
      packages: await ctx.packages.list(locale),
      catalogs: ctx.config.CATALOG_URLS,
      limits: { maxBytes: ctx.config.PACKAGE_MAX_BYTES },
    };
  });

  app.get('/admin/catalog', async (req) => {
    await requireAdmin(ctx, req);
    const { refresh } = parse(CatalogQuery, req.query);
    return catalogList(ctx, refresh === '1');
  });

  app.post('/admin/packages/check', async (req) => {
    await requireAdmin(ctx, req);
    const { report, root } = await ctx.packages.check(await receiveZip(req));
    if (root) await rm(root, { recursive: true, force: true });
    return { report };
  });

  // Zip enviado (multipart) ou versão de um catálogo configurado (JSON).
  app.post('/admin/packages', async (req, reply) => {
    const userId = await requireAdmin(ctx, req);
    let buf: Buffer;
    let source: string;
    if (req.isMultipart()) {
      buf = await receiveZip(req);
      source = 'upload';
    } else {
      const body = parse(InstallFromCatalogSchema, req.body);
      const v = await findVersion(ctx, body.catalogUrl, body.kind, body.id, body.version);
      buf = await downloadVersion(body.catalogUrl, v, ctx.config.PACKAGE_MAX_BYTES);
      source = body.catalogUrl;
    }
    const report = await ctx.packages.install(buf, source, userId);
    reply.code(201);
    return { report };
  });

  app.delete('/admin/packages/:kind/:id', async (req) => {
    await requireAdmin(ctx, req);
    const { kind, id } = parse(PackageParams, req.params);
    const { force } = parse(RemoveQuery, req.query);
    return ctx.packages.uninstall(kind, id, force === '1');
  });

  // Compartilhar conteúdo: o mestre (compêndio da campanha) ou o dono (biblioteca).
  app.post('/compendiums/:id/export-pack', async (req, reply) => {
    const userId = requireUser(req);
    const { id } = parse(CompendiumParams, req.params);
    const input = parse(ExportPackSchema, req.body);
    const out = await exportCompendiumAsPack(ctx, userId, id, input);
    reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', `attachment; filename="${out.fileName}"`)
      .header('Cache-Control', 'no-store')
      .header('X-Pack-Entries', String(out.entries))
      .header('X-Pack-Skipped', String(out.skipped));
    return reply.send(out.zip);
  });
}
