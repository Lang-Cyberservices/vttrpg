/**
 * Inventário (RN-040..045) e efeitos/condições (RN-064/RN-065). Mexer em
 * itens e efeitos exige posse de dono (o mestre é dono de tudo); a ficha
 * recalculada sai para cada espectador pelos emissores de sempre.
 */
import {
  AddEffectSchema,
  CreateItemSchema,
  MoveItemSchema,
  SheetError,
  UpdateItemSchema,
  UseItemSchema,
  canSeeField,
  localize,
  validateModifier,
  validateSheetChanges,
  type ItemTypeView,
  type SheetValues,
} from '@vttrpg/shared';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { actors, combatants, combats, effects, items, tokens } from '../db/schema.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../http/errors.js';
import {
  loadSheetContext,
  logChanges,
  META_PATHS,
  toEffectDto,
  type ItemRow,
} from '../services/actors.js';
import { assertSystemWritable } from '../services/systems.js';
import { executeAction } from './action-handlers.js';
import { emitEffectActors } from './combat-handlers.js';
import { emitActorChange, emitUnlinkedTokens } from './emit.js';
import { handle, type Kit, type Session } from './kit.js';
import { assertCampaignAsset } from './scene-handlers.js';
import { loadSheetTarget, type SheetTarget } from './sheet-target.js';
import type { IoSocket } from './types.js';

const Id = z.number().int().positive();

export function registerInventoryHandlers(kit: Kit, socket: IoSocket): void {
  const { ctx } = kit;
  const write = { needsCampaign: true, write: true } as const;

  /** Ator dono do item, com posse de dono e sistema gravável. */
  async function ownerTarget(s: Session, ref: { actorId?: number; tokenId?: number }) {
    const target = await loadSheetTarget(kit, s, ref);
    if (target.level !== 'owner') throw forbidden('Só donos mexem nisto');
    assertSystemWritable(target.sc.system);
    return target;
  }

  function itemType(target: SheetTarget, typeId: string): ItemTypeView {
    const type = target.sc.system.state.itemTypes.find((t) => t.id === typeId);
    if (!type) throw badRequest('Tipo de item desconhecido');
    if (type.actorTypes.length > 0 && !type.actorTypes.includes(target.actor.type)) {
      throw badRequest('Este tipo de ator não pode ter este item');
    }
    return type;
  }

  /** Valida campos do item: só os do tipo, sem campos que quem edita não vê. */
  function itemData(s: Session, target: SheetTarget, type: ItemTypeView, data: SheetValues) {
    let out;
    try {
      out = validateSheetChanges({ fields: type.fields }, data);
    } catch (err) {
      if (err instanceof SheetError) throw badRequest(err.message, { path: err.path });
      throw err;
    }
    for (const path of Object.keys(out)) {
      const field = type.fields.find((f) => f.key === path.split('.')[0]);
      if (!field || !canSeeField(field.visibility, target.level, s.role === 'gm')) {
        throw forbidden(`Você não pode alterar '${path}'`);
      }
    }
    return out as SheetValues;
  }

  async function loadItem(s: Session, id: number): Promise<ItemRow> {
    const row = await ctx.db.query.items.findFirst({
      where: and(eq(items.id, id), eq(items.campaignId, s.campaign.id)),
    });
    if (!row) throw notFound('Item não encontrado');
    return row;
  }

  async function emitActor(s: Session, actorId: number, before: SheetTarget['sc']) {
    const after = await loadSheetContext(ctx, s.campaign, [actorId]);
    await emitActorChange(kit, s.campaign.id, actorId, before, after);
    await emitUnlinkedTokens(kit, s.campaign, actorId, after);
  }

  handle(kit, socket, 'item:create', CreateItemSchema, write, async (input, s) => {
    const target = await ownerTarget(s, { actorId: input.actorId });
    const type = itemType(target, input.type);
    await assertCampaignAsset(kit, s.campaign.id, input.imageAssetId);
    const data = itemData(s, target, type, input.data);
    const last = await ctx.db
      .select({ max: sql<number>`COALESCE(MAX(${items.sort}), -1)` })
      .from(items)
      .where(eq(items.actorId, target.actor.id));
    const [res] = await ctx.db.insert(items).values({
      campaignId: s.campaign.id,
      actorId: target.actor.id,
      type: type.id,
      name: input.name,
      imageAssetId: input.imageAssetId,
      data,
      quantity: type.stackable ? input.quantity : Math.min(input.quantity, 1),
      sort: Number(last[0]?.max ?? -1) + 1,
    });
    await logChanges(ctx.db, {
      campaignId: s.campaign.id,
      entity: 'actor',
      entityId: target.actor.id,
      userId: s.userId,
      changes: [{ path: META_PATHS.item, from: null, to: input.name }],
    });
    await emitActor(s, target.actor.id, target.sc);
    return { id: res.insertId };
  });

  handle(kit, socket, 'item:update', UpdateItemSchema, write, async (input, s) => {
    const row = await loadItem(s, input.id);
    const target = await ownerTarget(s, { actorId: row.actorId });
    const type = itemType(target, row.type);
    const { data, quantity, imageAssetId, ...rest } = input.patch;
    if (imageAssetId !== undefined) await assertCampaignAsset(kit, s.campaign.id, imageAssetId);
    const set: Partial<typeof items.$inferInsert> = { ...rest };
    if (imageAssetId !== undefined) set.imageAssetId = imageAssetId;
    if (data) set.data = { ...row.data, ...itemData(s, target, type, data) };
    if (quantity !== undefined) set.quantity = type.stackable ? quantity : Math.min(quantity, 1);
    const [res] = await ctx.db
      .update(items)
      .set({ ...set, version: sql`${items.version} + 1` })
      .where(and(eq(items.id, row.id), eq(items.version, input.version)));
    if (res.affectedRows === 0) throw conflict('O item foi alterado por outra pessoa');
    if (quantity !== undefined && quantity !== row.quantity) {
      await logChanges(ctx.db, {
        campaignId: s.campaign.id,
        entity: 'actor',
        entityId: row.actorId,
        userId: s.userId,
        changes: [{ path: `${META_PATHS.item}:${row.name}`, from: row.quantity, to: quantity }],
      });
    }
    await emitActor(s, row.actorId, target.sc);
    return { id: row.id };
  });

  handle(kit, socket, 'item:delete', z.object({ id: Id }), write, async (input, s) => {
    const row = await loadItem(s, input.id);
    const target = await ownerTarget(s, { actorId: row.actorId });
    await ctx.db.delete(items).where(eq(items.id, row.id));
    await logChanges(ctx.db, {
      campaignId: s.campaign.id,
      entity: 'actor',
      entityId: row.actorId,
      userId: s.userId,
      changes: [{ path: META_PATHS.item, from: row.name, to: null }],
    });
    await emitActor(s, row.actorId, target.sc);
    return { id: row.id };
  });

  // Equipar (RN-043): a linha do ator fica travada enquanto confere a lotação do espaço.
  handle(kit, socket, 'item:move', MoveItemSchema, write, async (input, s) => {
    const row = await loadItem(s, input.id);
    const target = await ownerTarget(s, { actorId: row.actorId });
    const type = itemType(target, row.type);
    if (input.slot !== null && !type.slots.includes(input.slot)) {
      throw badRequest('Este item não vai neste espaço');
    }
    const slot = target.sc.system.state.slots.find((x) => x.id === input.slot);
    await ctx.db.transaction(async (tx) => {
      await tx
        .select({ id: actors.id })
        .from(actors)
        .where(eq(actors.id, row.actorId))
        .for('update');
      if (slot) {
        const used = await tx
          .select({ id: items.id })
          .from(items)
          .where(and(eq(items.actorId, row.actorId), eq(items.slot, slot.id)));
        if (used.filter((u) => u.id !== row.id).length >= slot.max) {
          throw new AppError(409, 'slot_full', 'Este espaço já está ocupado');
        }
      }
      const [res] = await tx
        .update(items)
        .set({ slot: input.slot, version: sql`${items.version} + 1` })
        .where(and(eq(items.id, row.id), eq(items.version, input.version)));
      if (res.affectedRows === 0) throw conflict('O item foi alterado por outra pessoa');
    });
    await logChanges(ctx.db, {
      campaignId: s.campaign.id,
      entity: 'actor',
      entityId: row.actorId,
      userId: s.userId,
      changes: [{ path: `${META_PATHS.equip}:${row.name}`, from: row.slot, to: input.slot }],
    });
    await emitActor(s, row.actorId, target.sc);
    return { id: row.id };
  });

  // Ação do item (atacar, beber), com `_item.*` e `consume`.
  handle(kit, socket, 'item:use', UseItemSchema, write, async (input, s) => {
    const row = await loadItem(s, input.id);
    const target = await ownerTarget(
      s,
      input.tokenId ? { tokenId: input.tokenId } : { actorId: row.actorId },
    );
    if (target.actor.id !== row.actorId) throw badRequest('O item não é deste token');
    const type = itemType(target, row.type);
    const action = type.actions.find((a) => a.id === input.actionId);
    if (!action) throw badRequest('Ação desconhecida para este item');
    const result = await executeAction(kit, s, target, action, {
      locale: input.locale,
      visibility: input.visibility,
      item: { row, type },
    });
    kit.events.emit(
      s.campaign.id,
      'item.used',
      {
        itemId: row.id,
        actorId: row.actorId,
        tokenId: target.token?.id ?? null,
        actionId: action.id,
        name: row.name,
      },
      { kind: 'gm' },
    );
    return result;
  });

  // Condição do sistema ou efeito livre, com duração (RN-064/RN-065).
  handle(kit, socket, 'effect:add', AddEffectSchema, write, async (input, s) => {
    if (input.hidden && s.role !== 'gm') throw forbidden('Só o mestre cria efeitos ocultos');
    const target = await ownerTarget(s, input);
    const state = target.sc.system.state;
    let name = input.name;
    let icon = input.icon ?? '✨';
    let modifiers = input.modifiers;
    if (input.conditionId) {
      const cond = state.conditions.find((c) => c.id === input.conditionId);
      if (!cond) throw badRequest('Condição desconhecida');
      name ??= localize(cond.label, 'pt-BR');
      icon = input.icon ?? cond.icon;
      modifiers = [];
    }
    for (const m of modifiers) {
      const errs = validateModifier(m, target.cfg, state.settingsDef);
      if (errs.length) throw badRequest(errs.join('; '));
    }
    // Rodadas e turnos se prendem ao combate em que o portador está.
    let combatId: number | null = null;
    let anchor: number | null = null;
    let appliedRound: number | null = null;
    let appliedTurnId: number | null = null;
    if (input.unit === 'rounds' || input.unit === 'turns') {
      const found = await ctx.db
        .select({ c: combatants, combat: combats, t: tokens })
        .from(combatants)
        .innerJoin(combats, eq(combats.id, combatants.combatId))
        .innerJoin(tokens, eq(tokens.id, combatants.tokenId))
        .where(
          target.token
            ? eq(combatants.tokenId, target.token.id)
            : and(eq(tokens.actorId, target.actor.id), eq(tokens.actorLink, true)),
        );
      const pick = found.find((f) => f.combat.started) ?? found[0];
      if (pick) {
        combatId = pick.combat.id;
        anchor = pick.combat.started ? (pick.combat.activeCombatantId ?? pick.c.id) : pick.c.id;
        appliedRound = pick.combat.round;
        appliedTurnId = pick.combat.activeCombatantId;
      }
    }
    const [res] = await ctx.db.insert(effects).values({
      campaignId: s.campaign.id,
      actorId: target.actor.id,
      tokenId: target.token?.id ?? null,
      conditionId: input.conditionId ?? null,
      name: name!,
      icon,
      modifiers,
      unit: input.unit,
      remaining: input.unit === 'rounds' || input.unit === 'turns' ? input.amount! : null,
      expiresAt: input.unit === 'seconds' ? new Date(Date.now() + input.amount! * 1000) : null,
      combatId,
      anchorCombatantId: anchor,
      appliedRound,
      appliedTurnId,
      hidden: input.hidden,
    });
    await logChanges(ctx.db, {
      campaignId: s.campaign.id,
      entity: target.token ? 'token' : 'actor',
      entityId: target.token?.id ?? target.actor.id,
      userId: s.userId,
      changes: [{ path: META_PATHS.effect, from: null, to: name! }],
    });
    await emitEffectActors(kit, s.campaign, [target.actor.id]);
    const row = (await ctx.db.query.effects.findFirst({ where: eq(effects.id, res.insertId) }))!;
    kit.events.emit(
      s.campaign.id,
      'effect.added',
      {
        effectId: row.id,
        actorId: row.actorId,
        tokenId: row.tokenId,
        label: row.name,
        conditionId: row.conditionId,
      },
      { kind: 'gm' },
    );
    return toEffectDto(target.sc, row);
  });

  handle(kit, socket, 'effect:remove', z.object({ id: Id }), write, async (input, s) => {
    const row = await ctx.db.query.effects.findFirst({
      where: and(eq(effects.id, input.id), eq(effects.campaignId, s.campaign.id)),
    });
    if (!row || (row.hidden && s.role !== 'gm')) throw notFound('Efeito não encontrado');
    await ownerTarget(s, row.tokenId ? { tokenId: row.tokenId } : { actorId: row.actorId });
    await ctx.db.delete(effects).where(eq(effects.id, row.id));
    await logChanges(ctx.db, {
      campaignId: s.campaign.id,
      entity: row.tokenId ? 'token' : 'actor',
      entityId: row.tokenId ?? row.actorId,
      userId: s.userId,
      changes: [{ path: META_PATHS.effect, from: row.name, to: null }],
    });
    await emitEffectActors(kit, s.campaign, [row.actorId]);
    kit.events.emit(s.campaign.id, 'effect.removed', { effectId: row.id }, { kind: 'gm' });
    return { id: row.id };
  });
}
