/**
 * Módulos na campanha (RN-113, RN-114): o mestre vê os instalados, ativa
 * aprovando as capacidades, configura, pausa e lê os logs. A mesa de todos
 * recebe só os módulos ativos (painéis e capacidades da ponte do iframe).
 */
import { z } from 'zod';
import {
  ModuleEnableSchema,
  ModuleIdSchema,
  ModuleSettingsSchema,
  ModuleStoreGetSchema,
  ModuleStoreSetSchema,
  type ModuleListDto,
  type ModuleLogLine,
} from '@vttrpg/shared';
import { badRequest, forbidden } from '../http/errors.js';
import { moduleLogKey } from '../modules/runtime.js';
import { toModuleInfo } from '../modules/registry.js';
import {
  activeModules,
  activeModulesFor,
  campaignModuleRows,
  disableModule,
  enableModule,
  storeGet,
  storeSet,
  toCampaignModuleDto,
  updateModuleSettings,
} from '../services/modules.js';
import { handle, type Kit, type Session } from './kit.js';
import { rooms, type IoSocket } from './types.js';

const Locale = z.object({ locale: z.string().max(10).default('pt-BR') });

export function registerModuleHandlers(kit: Kit, socket: IoSocket): void {
  const { ctx } = kit;
  const gmWrite = { needsCampaign: true, write: true, gmOnly: true } as const;

  async function list(s: Session, locale = 'pt-BR'): Promise<ModuleListDto> {
    const active = await activeModulesFor(ctx, s.campaign, s.role, locale);
    if (s.role !== 'gm') return { installed: [], campaign: [], active };
    const rows = await campaignModuleRows(ctx, s.campaign.id);
    return {
      installed: ctx.modules.list().map((m) => toModuleInfo(m, locale)),
      campaign: rows.map((r) => toCampaignModuleDto(ctx, s.campaign, r)),
      active,
    };
  }

  function changed(s: Session, moduleId: string) {
    kit.modules.invalidate(s.campaign.id, moduleId);
    kit.io.to(rooms.campaign(s.campaign.id)).emit('modules:changed', { moduleId });
  }

  handle(kit, socket, 'module:list', Locale, { needsCampaign: true }, async (input, s) =>
    list(s, input.locale),
  );

  handle(
    kit,
    socket,
    'module:enable',
    ModuleEnableSchema.extend(Locale.shape),
    gmWrite,
    async (input, s) => {
      await enableModule(ctx, s.campaign, s.userId, input.moduleId, input.granted);
      changed(s, input.moduleId);
      return list(s, input.locale);
    },
  );

  handle(
    kit,
    socket,
    'module:disable',
    ModuleIdSchema.extend(Locale.shape),
    gmWrite,
    async (input, s) => {
      await disableModule(ctx, s.campaign, input.moduleId);
      changed(s, input.moduleId);
      return list(s, input.locale);
    },
  );

  handle(kit, socket, 'module:settings', ModuleSettingsSchema, gmWrite, async (input, s) => {
    const settings = await updateModuleSettings(ctx, s.campaign, input.moduleId, input.settings);
    changed(s, input.moduleId);
    return { settings };
  });

  handle(
    kit,
    socket,
    'module:logs',
    ModuleIdSchema,
    { needsCampaign: true, gmOnly: true },
    async (input, s): Promise<ModuleLogLine[]> => {
      const key = moduleLogKey(ctx.config.NODE_ENV, s.campaign.id, input.moduleId);
      const lines = await ctx.redis.lrange(key, 0, 199).catch(() => [] as string[]);
      return lines.map((l) => JSON.parse(l) as ModuleLogLine);
    },
  );

  /** Módulo ativo com a capacidade `store` (painéis leem; o mestre grava). */
  async function storeModule(s: Session, moduleId: string) {
    const a = (await activeModules(ctx, s.campaign)).find((m) => m.mod.id === moduleId);
    if (!a) throw badRequest('Módulo não está ativo nesta campanha');
    if (!a.granted.has('store')) throw forbidden("O módulo não tem a capacidade 'store'");
    return a;
  }

  handle(
    kit,
    socket,
    'module:storeGet',
    ModuleStoreGetSchema,
    { needsCampaign: true },
    async (input, s) => {
      await storeModule(s, input.moduleId);
      return { value: await storeGet(ctx, s.campaign.id, input.moduleId, input.key) };
    },
  );

  handle(kit, socket, 'module:storeSet', ModuleStoreSetSchema, gmWrite, async (input, s) => {
    await storeModule(s, input.moduleId);
    await storeSet(ctx, s.campaign.id, input.moduleId, input.key, input.value);
    kit.io
      .to(rooms.campaign(s.campaign.id))
      .emit('module:store', { moduleId: input.moduleId, key: input.key });
    return null;
  });
}
