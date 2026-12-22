import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join, normalize, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { toModuleInfo } from '../modules/registry.js';
import { SDK_CLIENT_JS } from '../modules/sdk-client.js';
import { requireUser } from './auth-hook.js';
import { notFound, parse } from './errors.js';

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  png: 'image/png',
  svg: 'image/svg+xml',
  webp: 'image/webp',
};

const Params = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
  '*': z
    .string()
    .max(200)
    .regex(/^([a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(html|js|css|json|png|svg|webp)$/),
});

/**
 * Página do painel: isolada mesmo se aberta fora do iframe (`sandbox`), sem
 * rede (`connect-src 'none'`) e sem carregar nada de fora da instância, para
 * que o painel não vaze o que vê.
 */
const PANEL_CSP = [
  'sandbox allow-scripts',
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join('; ');

export function registerModuleRoutes(app: FastifyInstance, ctx: AppContext): void {
  // Módulos instalados nesta instância (o mestre ativa por campanha pelo socket).
  app.get('/modules', async (req) => {
    requireUser(req);
    const locale =
      typeof (req.query as { locale?: unknown }).locale === 'string'
        ? (req.query as { locale: string }).locale
        : 'pt-BR';
    return ctx.modules.list().map((m) => toModuleInfo(m, locale));
  });

  // Arquivos dos painéis. Públicos como o próprio app: o iframe isolado não
  // envia cookie ao carregar scripts e estilos. Só a pasta do módulo.
  app.get('/modules/:id/files/*', async (req, reply) => {
    const params = parse(Params, req.params);
    const mod = ctx.modules.get(params.id);
    if (!mod?.manifest) throw notFound();
    const rel = params['*'];
    if (rel.split('/').some((p) => p === '..' || p === '.')) throw notFound();
    const path = normalize(join(mod.dir, rel));
    if (!path.startsWith(mod.dir + sep)) throw notFound();
    // Código de servidor e manifesto não são servidos.
    if (rel === mod.manifest.server || rel === 'module.json') throw notFound();
    const info = await stat(path).catch(() => null);
    if (!info?.isFile() || info.size > 5 * 1024 * 1024) throw notFound();
    const ext = rel.split('.').pop()!;
    if (ext === 'html') {
      // O SDK entra antes de qualquer script do painel, por caminho relativo
      // (funciona atrás de qualquer prefixo, como o /api do proxy).
      const up = '../'.repeat(3 + rel.split('/').length - 1);
      const tag = `<script src="${up}sdk/vtt-client.js"></script>`;
      const html = await readFile(path, 'utf8');
      const body = /<head[^>]*>/i.test(html)
        ? html.replace(/<head[^>]*>/i, (m) => `${m}${tag}`)
        : tag + html;
      return reply
        .header('Content-Type', MIME.html!)
        .header('Cache-Control', 'no-cache')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', PANEL_CSP)
        .send(body);
    }
    reply
      .header('Content-Type', MIME[ext]!)
      .header('Content-Length', info.size)
      .header('Cache-Control', 'no-cache')
      .header('X-Content-Type-Options', 'nosniff');
    return reply.send(createReadStream(path));
  });

  app.get('/sdk/vtt-client.js', async (_req, reply) =>
    reply
      .header('Content-Type', 'text/javascript; charset=utf-8')
      .header('Cache-Control', 'no-cache')
      .header('X-Content-Type-Options', 'nosniff')
      .send(SDK_CLIENT_JS),
  );
}
