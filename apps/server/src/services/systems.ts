/**
 * Sistema resolvido de uma campanha: manifesto instalado + personalização da
 * campanha + checagem de versão (RN-011/RN-025).
 */
import { and, eq } from 'drizzle-orm';
import {
  SystemConfigSchema,
  actorTypeForPlayer,
  itemTypeForPlayer,
  isSafeUpgrade,
  resolveSystem,
  type ActorTypeView,
  type CampaignSystemConfig,
  type SystemConfig,
  type SystemManifest,
  type SystemStateDto,
  type Viewer,
} from '@vttrpg/shared';
import type { AppContext } from '../context.js';
import type { Database } from '../db/client.js';
import { systemConfigs } from '../db/schema.js';
import { AppError } from '../http/errors.js';
import type { CampaignRow } from './membership.js';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface CampaignSystem {
  state: SystemStateDto;
  manifest: SystemManifest | null;
  /** Campos de um tipo de ator (vazio se o tipo não existe neste sistema). */
  cfgFor(type: string): SystemConfig;
  actorType(type: string): ActorTypeView | undefined;
}

const EMPTY: SystemConfig = { fields: [] };

export async function loadCampaignConfig(
  db: Database | Tx,
  campaignId: number,
  systemId: string,
): Promise<{ config: CampaignSystemConfig; version: number }> {
  const row = await db.query.systemConfigs.findFirst({
    where: and(eq(systemConfigs.campaignId, campaignId), eq(systemConfigs.systemId, systemId)),
  });
  if (!row) return { config: {}, version: 1 };
  const config: CampaignSystemConfig = { settings: row.config.settings ?? {} };
  // Campos personalizados guardados passam pelo schema de novo (defaults novos, lixo fora).
  if (row.config.fields) {
    const parsed = SystemConfigSchema.safeParse({ fields: row.config.fields });
    if (parsed.success) config.fields = parsed.data.fields;
  }
  return { config, version: row.version };
}

export async function loadCampaignSystem(
  ctx: AppContext,
  campaign: Pick<CampaignRow, 'id' | 'systemId' | 'systemVersion'>,
  db: Database | Tx = ctx.db,
): Promise<CampaignSystem> {
  const manifest = ctx.systems.usable(campaign.systemId);
  const { config, version } = await loadCampaignConfig(db, campaign.id, campaign.systemId);
  if (!manifest) {
    const summary = ctx.systems.get(campaign.systemId)?.summary;
    return {
      manifest: null,
      cfgFor: () => EMPTY,
      actorType: () => undefined,
      state: {
        systemId: campaign.systemId,
        name: summary?.name ?? campaign.systemId,
        systemVersion: summary?.version ?? null,
        available: false,
        customizable: false,
        customFields: null,
        actorTypes: [],
        itemTypes: [],
        slots: [],
        conditions: [],
        tiebreak: null,
        settingsDef: [],
        settings: {},
        version,
        upgradeRequired: null,
      },
    };
  }
  const resolved = resolveSystem(manifest, config);
  const from = campaign.systemVersion;
  const upgradeRequired =
    from && !isSafeUpgrade(from, manifest.version) ? { from, to: manifest.version } : null;
  const types = new Map(resolved.actorTypes.map((t) => [t.id, t]));
  return {
    manifest,
    cfgFor: (type) => (types.has(type) ? { fields: types.get(type)!.fields } : EMPTY),
    actorType: (type) => types.get(type),
    state: {
      systemId: manifest.id,
      name: manifest.name,
      systemVersion: manifest.version,
      available: true,
      customizable: manifest.customizableFields,
      customFields: resolved.customFields,
      actorTypes: resolved.actorTypes,
      itemTypes: resolved.itemTypes,
      slots: manifest.slots,
      conditions: manifest.conditions,
      tiebreak: manifest.combat?.tiebreak ?? null,
      settingsDef: manifest.settings,
      settings: resolved.settings,
      version,
      upgradeRequired,
    },
  };
}

/** O que cada um recebe do sistema: jogadores não veem campos só do mestre. */
export function systemFor(state: SystemStateDto, viewer: Viewer): SystemStateDto {
  if (viewer.role === 'gm') return state;
  return {
    ...state,
    customFields: state.customFields?.filter((f) => f.visibility !== 'gm') ?? null,
    actorTypes: state.actorTypes.map(actorTypeForPlayer),
    itemTypes: state.itemTypes.map(itemTypeForPlayer),
  };
}

/** Escrever em fichas exige o sistema disponível e sem atualização pendente. */
export function assertSystemWritable(system: CampaignSystem): void {
  if (!system.state.available) {
    throw new AppError(409, 'system_unavailable', 'O sistema desta campanha não está instalado');
  }
  if (system.state.upgradeRequired) {
    throw new AppError(
      409,
      'system_upgrade_required',
      'O sistema foi atualizado para uma versão incompatível: o mestre precisa confirmar',
    );
  }
}
