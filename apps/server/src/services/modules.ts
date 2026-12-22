/**
 * Módulos por campanha (RN-113, RN-114): o mestre ativa, aprova as
 * capacidades pedidas e ajusta as configurações. Um módulo ativo fica parado
 * (sem rodar nada) quando deixa de estar disponível, quando uma versão nova
 * pede capacidades a mais, quando falha seguidas vezes ou quando o sistema da
 * campanha não é compatível.
 */
import { and, eq, sql } from 'drizzle-orm';
import {
  normalizeModuleSettings,
  satisfies,
  type ActiveModuleDto,
  type Capability,
  type CampaignModuleDto,
  type ModuleManifest,
  type ModuleSettings,
} from '@vttrpg/shared';
import type { AppContext } from '../context.js';
import { campaignModules, moduleStore } from '../db/schema.js';
import { badRequest, notFound } from '../http/errors.js';
import { toModuleInfo, type InstalledModule } from '../modules/registry.js';
import type { CampaignRow } from './membership.js';

export type CampaignModuleRow = typeof campaignModules.$inferSelect;

/** Limite do que um módulo guarda numa campanha. */
export const MAX_MODULE_STORE = 1024 * 1024;

export interface ActiveModule {
  mod: InstalledModule & { manifest: ModuleManifest };
  row: CampaignModuleRow;
  granted: Set<Capability>;
}

/** Por que um módulo ativo está parado (null = rodando). */
export function pausedReason(
  ctx: AppContext,
  campaign: Pick<CampaignRow, 'systemId' | 'systemVersion'>,
  row: CampaignModuleRow,
): string | null {
  const mod = ctx.modules.get(row.moduleId);
  if (!mod?.manifest || mod.status !== 'ok') {
    return mod ? `Indisponível: ${mod.errors.join('; ')}` : 'Módulo não instalado';
  }
  const m = mod.manifest;
  const granted = new Set(row.granted);
  const missing = m.capabilities.filter((c) => !granted.has(c.id));
  if (missing.length) {
    return `A versão ${m.version} pede capacidades novas: ${missing.map((c) => c.id).join(', ')}`;
  }
  const systemProblem = systemIncompatibility(m, campaign);
  if (systemProblem) return systemProblem;
  return row.pausedReason;
}

function systemIncompatibility(
  m: ModuleManifest,
  campaign: Pick<CampaignRow, 'systemId' | 'systemVersion'>,
): string | null {
  if (!m.systems) return null;
  const want = m.systems.find((x) => x.id === campaign.systemId);
  if (!want) return `Não funciona com o sistema '${campaign.systemId}'`;
  if (campaign.systemVersion && !satisfies(campaign.systemVersion, want.version)) {
    return `Precisa de '${want.id}' ${want.version}`;
  }
  return null;
}

export async function campaignModuleRows(
  ctx: AppContext,
  campaignId: number,
): Promise<CampaignModuleRow[]> {
  return ctx.db.select().from(campaignModules).where(eq(campaignModules.campaignId, campaignId));
}

export function toCampaignModuleDto(
  ctx: AppContext,
  campaign: Pick<CampaignRow, 'systemId' | 'systemVersion'>,
  row: CampaignModuleRow,
): CampaignModuleDto {
  return {
    moduleId: row.moduleId,
    enabled: row.enabled,
    granted: row.granted,
    approvedVersion: row.approvedVersion,
    paused: row.enabled ? pausedReason(ctx, campaign, row) : null,
    settings: row.settings,
  };
}

/** Módulos ativos e rodando nesta campanha. */
export async function activeModules(
  ctx: AppContext,
  campaign: Pick<CampaignRow, 'id' | 'systemId' | 'systemVersion'>,
): Promise<ActiveModule[]> {
  const rows = await campaignModuleRows(ctx, campaign.id);
  const out: ActiveModule[] = [];
  for (const row of rows) {
    if (!row.enabled || pausedReason(ctx, campaign, row)) continue;
    const mod = ctx.modules.usable(row.moduleId)!;
    out.push({ mod, row, granted: new Set(row.granted) });
  }
  return out;
}

export async function activeModuleIds(
  ctx: AppContext,
  campaign: Pick<CampaignRow, 'id' | 'systemId' | 'systemVersion'>,
): Promise<Set<string>> {
  return new Set((await activeModules(ctx, campaign)).map((a) => a.mod.id));
}

/** O que a mesa precisa saber dos módulos ativos (painéis e capacidades). */
export async function activeModulesFor(
  ctx: AppContext,
  campaign: CampaignRow,
  role: string,
  locale = 'pt-BR',
): Promise<ActiveModuleDto[]> {
  return (await activeModules(ctx, campaign)).map((a) => {
    const info = toModuleInfo(a.mod, locale);
    return {
      id: a.mod.id,
      name: info.name,
      version: a.mod.manifest.version,
      granted: [...a.granted],
      panels: info.panels.filter((p) => !p.gmOnly || role === 'gm'),
    };
  });
}

/**
 * Ativa o módulo (ou aprova a versão nova): as capacidades aprovadas precisam
 * ser exatamente as pedidas, e as dependências já precisam estar ativas.
 */
export async function enableModule(
  ctx: AppContext,
  campaign: CampaignRow,
  userId: number,
  moduleId: string,
  granted: Capability[],
): Promise<void> {
  const mod = ctx.modules.get(moduleId);
  if (!mod) throw notFound('Módulo não encontrado');
  if (!mod.manifest || mod.status !== 'ok') {
    throw badRequest(`Módulo indisponível: ${mod.errors.join('; ')}`);
  }
  const m = mod.manifest;
  const asked = new Set(m.capabilities.map((c) => c.id));
  const given = new Set(granted);
  if (asked.size !== given.size || [...asked].some((c) => !given.has(c))) {
    throw badRequest('Aprove todas as capacidades que o módulo pede para ativá-lo');
  }
  const systemProblem = systemIncompatibility(m, campaign);
  if (systemProblem) throw badRequest(systemProblem);
  const active = await activeModuleIds(ctx, campaign);
  for (const dep of m.dependencies) {
    if (!active.has(dep.id)) throw badRequest(`Ative antes o módulo '${dep.id}'`);
  }
  const existing = await ctx.db.query.campaignModules.findFirst({
    where: and(eq(campaignModules.campaignId, campaign.id), eq(campaignModules.moduleId, moduleId)),
  });
  const settings = normalizeModuleSettings(m.settings, existing?.settings ?? {});
  await ctx.db
    .insert(campaignModules)
    .values({
      campaignId: campaign.id,
      moduleId,
      enabled: true,
      granted: [...given],
      approvedVersion: m.version,
      settings,
      enabledBy: userId,
      pausedReason: null,
    })
    .onDuplicateKeyUpdate({
      set: {
        enabled: true,
        granted: [...given],
        approvedVersion: m.version,
        settings,
        enabledBy: userId,
        pausedReason: null,
      },
    });
}

export async function disableModule(
  ctx: AppContext,
  campaign: CampaignRow,
  moduleId: string,
): Promise<void> {
  const active = await activeModules(ctx, campaign);
  const dependent = active.find((a) => a.mod.manifest.dependencies.some((d) => d.id === moduleId));
  if (dependent) throw badRequest(`O módulo '${dependent.mod.id}' depende dele: desative-o antes`);
  await ctx.db
    .update(campaignModules)
    .set({ enabled: false })
    .where(
      and(eq(campaignModules.campaignId, campaign.id), eq(campaignModules.moduleId, moduleId)),
    );
}

export async function updateModuleSettings(
  ctx: AppContext,
  campaign: CampaignRow,
  moduleId: string,
  input: Record<string, unknown>,
): Promise<ModuleSettings> {
  const mod = ctx.modules.get(moduleId);
  if (!mod?.manifest) throw notFound('Módulo não encontrado');
  let settings: ModuleSettings;
  try {
    settings = normalizeModuleSettings(mod.manifest.settings, input);
  } catch (err) {
    throw badRequest((err as Error).message);
  }
  const [res] = await ctx.db
    .update(campaignModules)
    .set({ settings })
    .where(
      and(eq(campaignModules.campaignId, campaign.id), eq(campaignModules.moduleId, moduleId)),
    );
  if (res.affectedRows === 0) throw badRequest('Ative o módulo antes de configurá-lo');
  return settings;
}

/** Pausa automática (falhas seguidas): o mestre retoma reativando. */
export async function pauseModule(
  ctx: AppContext,
  campaignId: number,
  moduleId: string,
  reason: string,
): Promise<void> {
  await ctx.db
    .update(campaignModules)
    .set({ pausedReason: reason.slice(0, 300) })
    .where(and(eq(campaignModules.campaignId, campaignId), eq(campaignModules.moduleId, moduleId)));
}

// ---------- Dados guardados pelo módulo ----------

export async function storeGet(
  ctx: AppContext,
  campaignId: number,
  moduleId: string,
  key: string,
): Promise<unknown> {
  const row = await ctx.db.query.moduleStore.findFirst({
    where: and(
      eq(moduleStore.campaignId, campaignId),
      eq(moduleStore.moduleId, moduleId),
      eq(moduleStore.key, key),
    ),
  });
  return row ? row.value : null;
}

/** Grava (ou apaga, com null/undefined) uma chave, respeitando o limite por módulo. */
export async function storeSet(
  ctx: AppContext,
  campaignId: number,
  moduleId: string,
  key: string,
  value: unknown,
): Promise<void> {
  const where = and(
    eq(moduleStore.campaignId, campaignId),
    eq(moduleStore.moduleId, moduleId),
    eq(moduleStore.key, key),
  );
  if (value === null || value === undefined) {
    await ctx.db.delete(moduleStore).where(where);
    return;
  }
  const json = JSON.stringify(value);
  if (json === undefined) throw badRequest('Valor não serializável');
  const size = Buffer.byteLength(json);
  await ctx.db.transaction(async (tx) => {
    const [used] = await tx
      .select({ total: sql<number>`COALESCE(SUM(${moduleStore.size}), 0)` })
      .from(moduleStore)
      .where(
        and(
          eq(moduleStore.campaignId, campaignId),
          eq(moduleStore.moduleId, moduleId),
          sql`${moduleStore.key} <> ${key}`,
        ),
      );
    if (Number(used?.total ?? 0) + size > MAX_MODULE_STORE) {
      throw badRequest('O módulo passou do limite de dados guardados (1 MB)');
    }
    await tx
      .insert(moduleStore)
      .values({ campaignId, moduleId, key, value: JSON.parse(json) as unknown, size })
      .onDuplicateKeyUpdate({ set: { value: JSON.parse(json) as unknown, size } });
  });
}
