/**
 * Sistemas instalados e troca do sistema de uma campanha (RN-011/RN-025).
 * A troca é em duas etapas: conferir (relatório) e aplicar. Valores da ficha
 * que o sistema novo não conhece ficam guardados, só deixam de aparecer:
 * voltar ao sistema anterior os traz de volta.
 */
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  Id,
  SwitchSystemSchema,
  isSafeUpgrade,
  resolveSystem,
  sheetPaths,
  type SwitchReportDto,
  type SwitchSystemInput,
} from '@vttrpg/shared';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { actors, campaigns } from '../db/schema.js';
import { assertWritable, requireGm, type CampaignRow } from '../services/membership.js';
import { requireUser } from './auth-hook.js';
import { badRequest, parse } from './errors.js';
import { toSummary } from './campaign-routes.js';

const Params = z.object({ id: Id });

async function buildReport(
  ctx: AppContext,
  campaign: CampaignRow,
  input: z.output<typeof SwitchSystemSchema>,
): Promise<SwitchReportDto> {
  const report: SwitchReportDto = {
    systemId: input.systemId,
    ok: false,
    errors: [],
    typeCounts: {},
    missingTypes: [],
    unknownFields: [],
    upgrade: null,
  };
  const installed = ctx.systems.get(input.systemId);
  const manifest = ctx.systems.usable(input.systemId);
  if (!manifest) {
    report.errors.push(
      installed
        ? `Sistema indisponível: ${installed.summary.errors.join('; ') || installed.summary.status}`
        : 'Sistema não instalado',
    );
    return report;
  }
  const same = manifest.id === campaign.systemId;
  if (same) {
    const from = campaign.systemVersion;
    if (from && !isSafeUpgrade(from, manifest.version)) {
      report.upgrade = { from, to: manifest.version };
    } else {
      report.errors.push('A campanha já usa este sistema');
    }
  }

  const rows = await ctx.db
    .select({ type: actors.type, data: actors.data })
    .from(actors)
    .where(eq(actors.campaignId, campaign.id));
  const resolved = resolveSystem(manifest, null);
  const targetTypes = new Map(resolved.actorTypes.map((t) => [t.id, t]));
  const unknown = new Set<string>();
  for (const r of rows) {
    report.typeCounts[r.type] = (report.typeCounts[r.type] ?? 0) + 1;
    const target = targetTypes.get(input.typeMap[r.type] ?? r.type);
    if (!target) continue;
    const paths = sheetPaths({ fields: target.fields });
    for (const key of Object.keys(r.data)) if (!paths.has(key)) unknown.add(key);
  }
  report.unknownFields = [...unknown].sort();
  report.missingTypes = Object.keys(report.typeCounts)
    .filter((t) => !targetTypes.has(t))
    .sort();
  for (const t of report.missingTypes) {
    const to = input.typeMap[t];
    if (!to) report.errors.push(`Escolha o novo tipo para os atores do tipo '${t}'`);
    else if (!targetTypes.has(to)) report.errors.push(`Tipo '${to}' não existe no sistema novo`);
  }
  report.ok = report.errors.length === 0;
  return report;
}

export function registerSystemRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/systems', async (req) => {
    requireUser(req);
    return { systems: ctx.systems.list() };
  });

  app.post('/campaigns/:id/system/check', async (req) => {
    const userId = requireUser(req);
    const { id } = parse(Params, req.params);
    const input = parse(SwitchSystemSchema, req.body as SwitchSystemInput);
    const { campaign } = await requireGm(ctx.db, id, userId);
    return { report: await buildReport(ctx, campaign, input) };
  });

  // Aplica a troca (ou confirma a atualização incompatível do mesmo sistema).
  app.post('/campaigns/:id/system', async (req) => {
    const userId = requireUser(req);
    const { id } = parse(Params, req.params);
    const input = parse(SwitchSystemSchema, req.body as SwitchSystemInput);
    const { campaign } = await requireGm(ctx.db, id, userId);
    assertWritable(campaign);
    const report = await buildReport(ctx, campaign, input);
    if (!report.ok) throw badRequest(report.errors[0]!, { report });
    const manifest = ctx.systems.usable(input.systemId)!;
    await ctx.db.transaction(async (tx) => {
      for (const from of report.missingTypes) {
        await tx
          .update(actors)
          .set({ type: input.typeMap[from]!, version: sql`${actors.version} + 1` })
          .where(sql`${actors.campaignId} = ${campaign.id} AND ${actors.type} = ${from}`);
      }
      await tx
        .update(campaigns)
        .set({
          systemId: manifest.id,
          systemVersion: manifest.version,
          version: sql`${campaigns.version} + 1`,
        })
        .where(eq(campaigns.id, campaign.id));
    });
    const updated = (await ctx.db.query.campaigns.findFirst({ where: eq(campaigns.id, id) }))!;
    ctx.realtime?.campaignChanged(updated);
    await ctx.realtime?.systemChanged(updated.id);
    return { campaign: toSummary(updated, 'gm'), report };
  });
}
