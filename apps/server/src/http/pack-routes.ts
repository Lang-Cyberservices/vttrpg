import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { requireUser } from './auth-hook.js';
import { notFound, parse } from './errors.js';

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

const Params = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
  // Só um nome de arquivo: nada de barras nem "..".
  file: z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,99}\.(png|jpe?g|webp)$/),
});

/** Imagens dos pacotes de conteúdo instalados (só leitura, para quem está logado). */
export function registerPackRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/packs/:id/images/:file', async (req, reply) => {
    requireUser(req);
    const { id, file } = parse(Params, req.params);
    const pack = ctx.packs.get(id);
    if (!pack || file.includes('..')) throw notFound();
    const path = join(pack.dir, 'images', file);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw notFound();
    reply
      .header('Content-Type', MIME[file.split('.').pop()!]!)
      .header('Content-Length', info.size)
      .header('Cache-Control', 'private, max-age=86400')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'");
    return reply.send(createReadStream(path));
  });
}
