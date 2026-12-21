/** Export e import de campanha (RN-120..122). */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Id } from '@vttrpg/shared';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { requireGm } from '../services/membership.js';
import { exportCampaign } from '../transfer/export.js';
import { applyImport, checkImport, readZip, type ZipContents } from '../transfer/import.js';
import { requireUser } from './auth-hook.js';
import { AppError, badRequest, parse } from './errors.js';

const Params = z.object({ id: Id });
const ExportQuery = z.object({ chat: z.enum(['0', '1']).default('0') });
const NameSchema = z.string().trim().min(1).max(120);

/** Nome seguro para o arquivo baixado. */
function fileName(name: string): string {
  const base = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${base || 'campanha'}-${new Date().toISOString().slice(0, 10)}.zip`;
}

export function registerTransferRoutes(app: FastifyInstance, ctx: AppContext): void {
  // Só o mestre exporta: o arquivo leva tudo, inclusive o que é só do mestre.
  app.get('/campaigns/:id/export', async (req, reply) => {
    const userId = requireUser(req);
    const { id } = parse(Params, req.params);
    const { chat } = parse(ExportQuery, req.query);
    const { campaign } = await requireGm(ctx.db, id, userId);
    const stream = await exportCampaign(ctx, campaign, { chat: chat === '1' });
    reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', `attachment; filename="${fileName(campaign.name)}"`)
      .header('Cache-Control', 'no-store');
    return reply.send(stream);
  });

  async function receive(req: FastifyRequest) {
    const file = await req.file({ limits: { fileSize: ctx.config.IMPORT_MAX_BYTES, files: 1 } });
    if (!file) throw badRequest('Envie o zip no campo "file"');
    const fields = file.fields as Record<string, { value?: unknown } | undefined>;
    const zip: ZipContents = await readZip(file.file, ctx.config.IMPORT_MAX_BYTES);
    if (file.file.truncated) throw new AppError(413, 'too_large', 'Arquivo maior que o permitido');
    return { zip, fields };
  }

  app.post('/campaigns/import/check', async (req) => {
    requireUser(req);
    const { zip } = await receive(req);
    return { report: checkImport(ctx, zip).report };
  });

  // Sempre cria uma campanha nova (RN-122): nada existente é sobrescrito.
  app.post('/campaigns/import', async (req, reply) => {
    const userId = requireUser(req);
    const { zip, fields } = await receive(req);
    const { report, data } = checkImport(ctx, zip);
    if (!data) throw badRequest('O arquivo não pode ser importado', { report });
    const rawName = fields.name?.value;
    const name = NameSchema.safeParse(
      typeof rawName === 'string' && rawName ? rawName : report.name,
    );
    if (!name.success) throw badRequest('Nome inválido');
    const campaignId = await applyImport(ctx, userId, data, zip, name.data);
    reply.code(201);
    return { campaignId, report };
  });
}
