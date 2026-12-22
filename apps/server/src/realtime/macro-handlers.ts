/**
 * Macros (RN-100..103). Cada passo vira uma operação comum (`dispatch`) com a
 * sessão de quem executa: a macro nunca pode mais do que a pessoa. Scripts
 * rodam no QuickJS isolado; só o mestre os escreve, a não ser que a campanha
 * permita aos jogadores.
 */
import { evaluateFormula, FormulaError } from '@vttrpg/formula';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  CreateMacroSchema,
  MACRO_SLOTS,
  MacroIdSchema,
  MacroSlotSchema,
  RunMacroSchema,
  UpdateMacroSchema,
  type ChatMessageDto,
  type MacroDto,
  type MacroListDto,
  type MacroStep,
  type RunActionResultDto,
  type RunMacroResultDto,
} from '@vttrpg/shared';
import { campaigns, items, macroSlots, macros, users } from '../db/schema.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../http/errors.js';
import { runMacroScript } from '../modules/runtime.js';
import { SandboxError } from '../modules/sandbox.js';
import { loadCombatState } from './combat-handlers.js';
import { dispatch, handle, type Kit, type Session } from './kit.js';
import { loadSheetTarget, viewFor } from './sheet-target.js';
import { rooms, type IoSocket } from './types.js';

type MacroRow = typeof macros.$inferSelect;

export function allowPlayerScripts(campaign: { settings: Record<string, unknown> }): boolean {
  return campaign.settings.allowPlayerScripts === true;
}

export function registerMacroHandlers(kit: Kit, socket: IoSocket): void {
  const { ctx } = kit;
  const write = { needsCampaign: true, write: true } as const;

  const canSee = (row: MacroRow, s: Session) =>
    row.ownerId === s.userId || row.shared || s.role === 'gm';
  const canEdit = (row: MacroRow, s: Session) => row.ownerId === s.userId || s.role === 'gm';

  async function toDto(row: MacroRow, s: Session, names?: Map<number, string>): Promise<MacroDto> {
    let ownerName = names?.get(row.ownerId);
    if (ownerName === undefined) {
      const u = await ctx.db.query.users.findFirst({ where: eq(users.id, row.ownerId) });
      ownerName = u?.displayName ?? '';
    }
    return {
      id: row.id,
      ownerId: row.ownerId,
      ownerName,
      name: row.name,
      icon: row.icon,
      kind: row.kind,
      steps: row.steps,
      script: row.script,
      shared: row.shared,
      canEdit: canEdit(row, s),
      version: row.version,
    };
  }

  async function load(s: Session, id: number): Promise<MacroRow> {
    const row = await ctx.db.query.macros.findFirst({
      where: and(eq(macros.id, id), eq(macros.campaignId, s.campaign.id)),
    });
    if (!row || !canSee(row, s)) throw notFound('Macro não encontrada');
    return row;
  }

  function assertScriptAllowed(s: Session) {
    if (s.role !== 'gm' && !allowPlayerScripts(s.campaign)) {
      throw forbidden('Só o mestre escreve macros com script nesta campanha');
    }
  }

  const changed = (s: Session, id: number, deleted = false) =>
    kit.io
      .to(rooms.campaign(s.campaign.id))
      .emit('macros:changed', { id, ...(deleted ? { deleted } : {}) });

  handle(
    kit,
    socket,
    'macro:list',
    z.object({}),
    { needsCampaign: true },
    async (_i, s): Promise<MacroListDto> => {
      const rows = await ctx.db
        .select()
        .from(macros)
        .where(
          and(
            eq(macros.campaignId, s.campaign.id),
            s.role === 'gm' ? sql`TRUE` : or(eq(macros.ownerId, s.userId), eq(macros.shared, true)),
          ),
        )
        .orderBy(macros.name, macros.id);
      const ownerIds = [...new Set(rows.map((r) => r.ownerId))];
      const names = new Map<number, string>();
      if (ownerIds.length) {
        for (const u of await ctx.db
          .select({ id: users.id, name: users.displayName })
          .from(users)
          .where(inArray(users.id, ownerIds))) {
          names.set(u.id, u.name);
        }
      }
      const slotRows = await ctx.db
        .select()
        .from(macroSlots)
        .where(and(eq(macroSlots.campaignId, s.campaign.id), eq(macroSlots.userId, s.userId)));
      const visible = new Set(rows.map((r) => r.id));
      const slots: (number | null)[] = Array.from({ length: MACRO_SLOTS }, () => null);
      for (const r of slotRows) {
        if (r.slot < MACRO_SLOTS && visible.has(r.macroId)) slots[r.slot] = r.macroId;
      }
      return {
        macros: await Promise.all(rows.map((r) => toDto(r, s, names))),
        slots,
        allowPlayerScripts: allowPlayerScripts(s.campaign),
      };
    },
  );

  handle(kit, socket, 'macro:create', CreateMacroSchema, write, async (input, s) => {
    if (s.role === 'observer') throw forbidden('Observadores não criam macros');
    if (input.kind === 'script') assertScriptAllowed(s);
    const [res] = await ctx.db.insert(macros).values({
      campaignId: s.campaign.id,
      ownerId: s.userId,
      name: input.name,
      icon: input.icon,
      kind: input.kind,
      steps: input.kind === 'steps' ? input.steps : [],
      script: input.kind === 'script' ? input.script : '',
      shared: input.shared,
    });
    const row = (await ctx.db.query.macros.findFirst({ where: eq(macros.id, res.insertId) }))!;
    changed(s, row.id);
    return toDto(row, s);
  });

  handle(kit, socket, 'macro:update', UpdateMacroSchema, write, async (input, s) => {
    const row = await load(s, input.id);
    if (!canEdit(row, s)) throw forbidden('Só o dono ou o mestre edita a macro');
    const next = { ...row, ...input.patch };
    if (
      next.kind === 'script' &&
      (input.patch.script !== undefined || input.patch.kind === 'script')
    ) {
      assertScriptAllowed(s);
    }
    if (next.kind === 'steps' && next.steps.length === 0)
      throw badRequest('A macro precisa de um passo');
    if (next.kind === 'script' && !next.script.trim())
      throw badRequest('A macro precisa de um script');
    const [res] = await ctx.db
      .update(macros)
      .set({ ...input.patch, version: sql`${macros.version} + 1` })
      .where(and(eq(macros.id, row.id), eq(macros.version, input.version)));
    const after = (await ctx.db.query.macros.findFirst({ where: eq(macros.id, row.id) }))!;
    if (res.affectedRows === 0) {
      throw conflict('A macro foi alterada por outra pessoa', { current: await toDto(after, s) });
    }
    changed(s, row.id);
    return toDto(after, s);
  });

  handle(kit, socket, 'macro:delete', MacroIdSchema, write, async (input, s) => {
    const row = await load(s, input.id);
    if (!canEdit(row, s)) throw forbidden('Só o dono ou o mestre apaga a macro');
    await ctx.db.delete(macros).where(eq(macros.id, row.id));
    changed(s, row.id, true);
    return { id: row.id };
  });

  handle(kit, socket, 'macro:slot', MacroSlotSchema, { needsCampaign: true }, async (input, s) => {
    const where = and(
      eq(macroSlots.campaignId, s.campaign.id),
      eq(macroSlots.userId, s.userId),
      eq(macroSlots.slot, input.slot),
    );
    if (input.macroId === null) {
      await ctx.db.delete(macroSlots).where(where);
    } else {
      await load(s, input.macroId);
      await ctx.db
        .insert(macroSlots)
        .values({
          campaignId: s.campaign.id,
          userId: s.userId,
          slot: input.slot,
          macroId: input.macroId,
        })
        .onDuplicateKeyUpdate({ set: { macroId: input.macroId } });
    }
    return null;
  });

  handle(
    kit,
    socket,
    'macro:settings',
    z.object({ allowPlayerScripts: z.boolean() }),
    { needsCampaign: true, write: true, gmOnly: true },
    async (input, s) => {
      await ctx.db
        .update(campaigns)
        .set({
          settings: { ...s.campaign.settings, allowPlayerScripts: input.allowPlayerScripts },
          version: sql`${campaigns.version} + 1`,
        })
        .where(eq(campaigns.id, s.campaign.id));
      changed(s, 0);
      return { allowPlayerScripts: input.allowPlayerScripts };
    },
  );

  handle(
    kit,
    socket,
    'macro:run',
    RunMacroSchema,
    write,
    async (input, s): Promise<RunMacroResultDto> => {
      const row = await load(s, input.id);
      const ref = input.tokenId
        ? { tokenId: input.tokenId }
        : input.actorId
          ? { actorId: input.actorId }
          : {};
      if (row.kind === 'script') {
        const context = await scriptContext(kit, s, ref);
        try {
          const { logs } = await runMacroScript(kit, s, row.script, context);
          return { rolls: [], logs };
        } catch (err) {
          if (err instanceof SandboxError) throw badRequest(`Erro no script: ${err.message}`);
          throw err;
        }
      }
      return runSteps(kit, s, row.steps, ref, input.locale);
    },
  );
}

/** O que o script enxerga em `vtt.context` (RN-101). */
async function scriptContext(
  kit: Kit,
  s: Session,
  ref: { tokenId?: number; actorId?: number },
): Promise<unknown> {
  let active: { tokenId: number; name: string } | null = null;
  if (s.campaign.activeSceneId) {
    const state = await loadCombatState(kit.ctx.db, { sceneId: s.campaign.activeSceneId });
    const c = state?.combatants.find((x) => x.id === state.combat.activeCombatantId);
    const t = c ? state!.tokens.get(c.tokenId) : undefined;
    if (c && t && (s.role === 'gm' || (!c.hidden && t.layer !== 'gm'))) {
      active = { tokenId: t.id, name: t.name };
    }
  }
  return {
    userId: s.userId,
    role: s.role,
    campaignId: s.campaign.id,
    sceneId: s.campaign.activeSceneId,
    tokenId: ref.tokenId ?? null,
    actorId: ref.actorId ?? null,
    activeCombatant: active,
  };
}

/** Executa os passos em ordem; o primeiro erro interrompe (os anteriores já valeram). */
async function runSteps(
  kit: Kit,
  s: Session,
  steps: MacroStep[],
  ref: { tokenId?: number; actorId?: number },
  locale: string,
): Promise<RunMacroResultDto> {
  const who = { userId: s.userId, campaignId: s.campaign.id };
  const rolls: RunMacroResultDto['rolls'] = [];
  let lastRoll = 0;
  const hasRef = ref.tokenId !== undefined || ref.actorId !== undefined;
  const needRef = (what: string) => {
    if (!hasRef) throw badRequest(`Selecione um token ou ficha para ${what}`);
  };
  const values = async () => (hasRef ? viewFor(await loadSheetTarget(kit, s, ref), s).values : {});
  const numeric = (formula: string, vals: Record<string, unknown>) => {
    try {
      return evaluateFormula(formula, (p) => {
        if (p === '_roll') return lastRoll;
        const v = vals[p];
        return typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'number' ? v : 0;
      });
    } catch (err) {
      if (err instanceof FormulaError) throw badRequest(`Fórmula '${formula}': ${err.message}`);
      throw err;
    }
  };
  const withRoll = (expr: string) => expr.replace(/\b_roll\b/g, String(lastRoll));
  const name = async () => {
    if (!hasRef) return '';
    const t = await loadSheetTarget(kit, s, ref);
    return t.token?.name || t.actor.name;
  };
  /** Valor de dano/cura: expressão de dados rola no chat; fórmula é calculada. */
  const amountOf = async (formula: string, label: string) => {
    if (/\d*d\d/i.test(formula)) {
      const msg = (await dispatch(
        kit,
        'roll',
        { expression: withRoll(formula), label, ...ref },
        who,
      )) as ChatMessageDto;
      lastRoll = msg.roll?.total ?? 0;
      rolls.push({ label, total: lastRoll });
      return lastRoll;
    }
    return Math.max(0, Math.floor(numeric(formula, await values())));
  };

  try {
    for (const step of steps) {
      switch (step.type) {
        case 'action': {
          needRef('rodar uma ação');
          const r = (await dispatch(
            kit,
            'action:run',
            { ...ref, actionId: step.actionId, locale },
            who,
          )) as RunActionResultDto;
          rolls.push(...r.rolls);
          if (r.rolls.length) lastRoll = r.rolls[r.rolls.length - 1]!.total;
          break;
        }
        case 'roll': {
          const msg = (await dispatch(
            kit,
            'roll',
            { expression: withRoll(step.formula), label: step.label, ...ref },
            who,
          )) as ChatMessageDto;
          lastRoll = msg.roll?.total ?? 0;
          rolls.push({ label: step.label ?? step.formula, total: lastRoll });
          break;
        }
        case 'message': {
          const who_ = await name();
          const text = step.text.replace(/\{name\}/g, who_).replace(/\{_roll\}/g, String(lastRoll));
          await dispatch(kit, 'chat:send', { text }, who);
          break;
        }
        case 'modify': {
          needRef('alterar a ficha');
          const vals = await values();
          const current = typeof vals[step.path] === 'number' ? (vals[step.path] as number) : 0;
          const v = numeric(step.value, vals);
          const next = step.op === 'set' ? v : step.op === 'add' ? current + v : current - v;
          await dispatch(kit, 'sheet:update', { ...ref, changes: { [step.path]: next } }, who);
          break;
        }
        case 'damage':
        case 'heal': {
          if (!ref.tokenId) throw badRequest('Selecione um token para aplicar dano ou cura');
          const amount = await amountOf(step.amount, step.type === 'damage' ? 'Dano' : 'Cura');
          await dispatch(
            kit,
            'damage:apply',
            {
              tokenIds: [ref.tokenId],
              amount,
              kind: step.type === 'damage' ? 'damage' : 'healing',
              half: step.type === 'damage' ? step.half : false,
              locale,
            },
            who,
          );
          break;
        }
        case 'consume': {
          needRef('gastar um item');
          const target = await loadSheetTarget(kit, s, ref);
          const item = await kit.ctx.db.query.items.findFirst({
            where: and(eq(items.actorId, target.actor.id), eq(items.name, step.item)),
          });
          if (!item) throw badRequest(`'${target.actor.name}' não tem '${step.item}'`);
          if (item.quantity < step.amount) throw badRequest(`Não há '${step.item}' suficiente`);
          const left = item.quantity - step.amount;
          const type = target.sc.system.state.itemTypes.find((t) => t.id === item.type);
          if (left === 0 && type?.deleteWhenEmpty) {
            await dispatch(kit, 'item:delete', { id: item.id }, who);
          } else {
            await dispatch(
              kit,
              'item:update',
              { id: item.id, version: item.version, patch: { quantity: left } },
              who,
            );
          }
          break;
        }
        case 'condition': {
          needRef('aplicar uma condição');
          await dispatch(
            kit,
            'effect:add',
            { ...ref, conditionId: step.conditionId, unit: step.unit, amount: step.amount },
            who,
          );
          break;
        }
      }
    }
  } catch (err) {
    if (err instanceof AppError) {
      throw new AppError(err.statusCode, err.code, `Macro parou: ${err.message}`, err.details);
    }
    throw err;
  }
  return { rolls, logs: [] };
}
