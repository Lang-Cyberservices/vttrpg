/**
 * Combate (RN-060..063, RN-067): rastreador por cena, iniciativa pelas regras
 * do sistema, turnos e rodadas, e a contagem dos efeitos com duração.
 * O estado vai inteiro a cada mudança, projetado para cada espectador.
 */
import { roll } from '@vttrpg/dice';
import { evaluateFormula } from '@vttrpg/formula';
import {
  CombatAddSchema,
  CombatIdSchema,
  CombatSceneSchema,
  CombatTurnSchema,
  CombatantRemoveSchema,
  CombatantUpdateSchema,
  RollInitiativeSchema,
  canSeeScene,
  controlsToken,
  substituteDiceRefs,
  tokenDisplayVisible,
  type CombatDto,
  type SheetValues,
  type Viewer,
} from '@vttrpg/shared';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { combatants, combats, effects, tokens } from '../db/schema.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../http/errors.js';
import { assetUrl } from '../http/asset-routes.js';
import {
  actorLevel,
  isPartyToken,
  loadSheetContext,
  sheetFor,
  type SheetContext,
} from '../services/actors.js';
import {
  beyondHighWater,
  nextTurn,
  prevTurn,
  tickEffects,
  turnOrder,
  type TickEffect,
} from '../services/combat.js';
import type { TokenRow } from '../services/dto.js';
import type { CampaignRow } from '../services/membership.js';
import { publishMessage } from './chat-publish.js';
import { campaignViewers, emitActorChange, emitActorTokens } from './emit.js';
import { handle, type Kit, type Session } from './kit.js';
import { loadScene } from './scene-handlers.js';
import type { IoSocket } from './types.js';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
export type CombatRow = typeof combats.$inferSelect;
export type CombatantRow = typeof combatants.$inferSelect;

export interface CombatState {
  combat: CombatRow;
  /** Na ordem dos turnos. */
  combatants: CombatantRow[];
  tokens: Map<number, TokenRow>;
}

export async function loadCombatState(
  db: Database | Tx,
  where: { sceneId: number } | { combatId: number },
  lock = false,
): Promise<CombatState | null> {
  const q = db
    .select()
    .from(combats)
    .where(
      'sceneId' in where ? eq(combats.sceneId, where.sceneId) : eq(combats.id, where.combatId),
    );
  const [combat] = lock ? await q.for('update') : await q;
  if (!combat) return null;
  const rows = await db
    .select({ c: combatants, t: tokens })
    .from(combatants)
    .innerJoin(tokens, eq(tokens.id, combatants.tokenId))
    .where(eq(combatants.combatId, combat.id))
    .orderBy(asc(combatants.id));
  return {
    combat,
    combatants: turnOrder(rows.map((r) => r.c)),
    tokens: new Map(rows.map((r) => [r.t.id, r.t])),
  };
}

/** Pode agir por este combatente (rolar iniciativa, passar a vez)? */
function canAct(state: CombatState, c: CombatantRow, sc: SheetContext, viewer: Viewer): boolean {
  if (viewer.role === 'gm') return true;
  const token = state.tokens.get(c.tokenId);
  if (!token) return false;
  return controlsToken(token, viewer, actorLevel(sc, token.actorId, viewer));
}

export function toCombatDto(state: CombatState, sc: SheetContext, viewer: Viewer): CombatDto {
  const isGm = viewer.role === 'gm';
  const list = state.combatants.filter((c) => {
    const token = state.tokens.get(c.tokenId);
    return isGm || (!c.hidden && token && token.layer !== 'gm');
  });
  const active = state.combat.activeCombatantId;
  return {
    id: state.combat.id,
    sceneId: state.combat.sceneId,
    round: state.combat.round,
    started: state.combat.started,
    activeCombatantId: list.some((c) => c.id === active) ? active : null,
    combatants: list.map((c) => {
      const token = state.tokens.get(c.tokenId)!;
      const level = actorLevel(sc, token.actorId, viewer);
      return {
        id: c.id,
        tokenId: c.tokenId,
        actorId: token.actorId,
        name: tokenDisplayVisible(token.displayName, token, viewer, level) ? token.name : '',
        imageUrl: token.imageAssetId ? assetUrl(token.imageAssetId) : null,
        initiative: c.initiative,
        hidden: c.hidden,
        defeated: c.defeated,
        canAct: canAct(state, c, sc, viewer),
      };
    }),
    version: state.combat.version,
  };
}

/** Combate da cena para quem pede (estado da cena). */
export async function combatFor(
  kit: Kit,
  campaign: CampaignRow,
  sceneId: number,
  viewer: Viewer,
): Promise<CombatDto | null> {
  const state = await loadCombatState(kit.ctx.db, { sceneId });
  if (!state) return null;
  const sc = await loadSheetContext(
    kit.ctx,
    campaign,
    [...state.tokens.values()].map((t) => t.actorId),
  );
  return toCombatDto(state, sc, viewer);
}

/** Entrega o combate (ou o fim dele) a quem está na cena. */
export async function emitCombat(kit: Kit, campaign: CampaignRow, sceneId: number): Promise<void> {
  const state = await loadCombatState(kit.ctx.db, { sceneId });
  const sc = state
    ? await loadSheetContext(
        kit.ctx,
        campaign,
        [...state.tokens.values()].map((t) => t.actorId),
      )
    : null;
  for (const { viewer, socketIds } of await campaignViewers(kit, campaign.id)) {
    if (!canSeeScene(sceneId, campaign.activeSceneId, viewer)) continue;
    kit.io.to(socketIds).emit('combat:updated', {
      sceneId,
      combat: state && sc ? toCombatDto(state, sc, viewer) : null,
    });
  }
}

/** Reenvia atores cujos efeitos mudaram (ficha, lista de efeitos e ícones nos tokens). */
export async function emitEffectActors(
  kit: Kit,
  campaign: CampaignRow,
  actorIds: Iterable<number>,
): Promise<void> {
  const ids = [...new Set(actorIds)];
  if (ids.length === 0) return;
  const sc = await loadSheetContext(kit.ctx, campaign, ids);
  for (const id of ids) {
    await emitActorChange(kit, campaign.id, id, sc, sc);
    await emitActorTokens(kit, campaign, id, sc);
  }
}

/**
 * Tira um token do combate antes de apagá-lo: se era a vez dele, o turno
 * passa ao próximo (sem contar efeitos).
 */
export async function removeTokenFromCombat(
  kit: Kit,
  campaign: CampaignRow,
  tokenId: number,
): Promise<void> {
  const rows = await kit.ctx.db
    .select({ id: combatants.id, combatId: combatants.combatId })
    .from(combatants)
    .where(eq(combatants.tokenId, tokenId));
  for (const r of rows) {
    const sceneId = await removeCombatant(kit, r.combatId, r.id);
    if (sceneId) await emitCombat(kit, campaign, sceneId);
  }
}

async function removeCombatant(kit: Kit, combatId: number, combatantId: number) {
  return kit.ctx.db.transaction(async (tx) => {
    const state = await loadCombatState(tx, { combatId }, true);
    if (!state) return null;
    const { combat } = state;
    if (combat.activeCombatantId === combatantId) {
      const rest = state.combatants.filter((c) => c.id !== combatantId);
      const idx = state.combatants.findIndex((c) => c.id === combatantId);
      // O próximo apto depois dele (ou o primeiro, numa rodada nova).
      const after = state.combatants.slice(idx + 1).find((c) => !c.defeated);
      const next = after ?? rest.find((c) => !c.defeated) ?? null;
      const round = after || !next ? combat.round : combat.round + 1;
      await tx
        .update(combats)
        .set({
          activeCombatantId: next?.id ?? null,
          round,
          version: sql`${combats.version} + 1`,
        })
        .where(eq(combats.id, combatId));
    } else {
      await tx
        .update(combats)
        .set({ version: sql`${combats.version} + 1` })
        .where(eq(combats.id, combatId));
    }
    await tx.delete(combatants).where(eq(combatants.id, combatantId));
    return combat.sceneId;
  });
}

/** Efeitos com rodadas/turnos carregados por combatentes deste combate. */
async function combatEffects(tx: Tx, state: CombatState): Promise<TickEffect[]> {
  const tokenIds = [...state.tokens.keys()];
  if (tokenIds.length === 0) return [];
  const linkedActors = [...state.tokens.values()]
    .filter((t) => t.actorLink && t.actorId)
    .map((t) => t.actorId!);
  const rows = await tx
    .select()
    .from(effects)
    .where(
      and(
        inArray(effects.unit, ['rounds', 'turns']),
        or(isNull(effects.combatId), eq(effects.combatId, state.combat.id)),
        or(
          inArray(effects.tokenId, tokenIds),
          linkedActors.length
            ? and(isNull(effects.tokenId), inArray(effects.actorId, linkedActors))
            : undefined,
        ),
      ),
    );
  return rows.map((e) => ({
    id: e.id,
    unit: e.unit as 'rounds' | 'turns',
    remaining: e.remaining ?? 1,
    anchorCombatantId: e.anchorCombatantId,
    carriers: state.combatants
      .filter((c) => {
        const t = state.tokens.get(c.tokenId)!;
        return e.tokenId ? c.tokenId === e.tokenId : t.actorLink && t.actorId === e.actorId;
      })
      .map((c) => c.id),
    appliedRound: e.appliedRound,
    appliedTurnId: e.appliedTurnId,
    actorId: e.actorId,
  }));
}

export function registerCombatHandlers(kit: Kit, socket: IoSocket): void {
  const { ctx } = kit;
  const gmWrite = { needsCampaign: true, write: true, gmOnly: true } as const;
  const write = { needsCampaign: true, write: true } as const;

  async function loadForSession(s: Session, combatId: number, tx: Database | Tx = ctx.db) {
    const state = await loadCombatState(tx, { combatId }, tx !== ctx.db);
    if (!state || state.combat.campaignId !== s.campaign.id)
      throw notFound('Combate não encontrado');
    const viewer = { userId: s.userId, role: s.role };
    if (!canSeeScene(state.combat.sceneId, s.campaign.activeSceneId, viewer)) {
      throw notFound('Combate não encontrado');
    }
    return state;
  }

  /** Público de um evento de combate: todos só se a cena for a ativa. */
  const combatAudience = (s: Session, sceneId: number, hidden = false) =>
    !hidden && s.campaign.activeSceneId === sceneId
      ? ({ kind: 'all' } as const)
      : ({ kind: 'gm' } as const);

  /** `combat.turn` com quem ganhou a vez (nome oculto vira null para o público). */
  async function emitTurn(s: Session, sceneId: number) {
    const state = await loadCombatState(ctx.db, { sceneId });
    if (!state?.combat.started) return;
    const active = state.combatants.find((c) => c.id === state.combat.activeCombatantId);
    const token = active ? state.tokens.get(active.tokenId) : undefined;
    // Oculto também quando a cena não é a ativa: os jogadores não a veem.
    const hidden =
      !!active?.hidden || token?.layer === 'gm' || s.campaign.activeSceneId !== sceneId;
    kit.events.emit(
      s.campaign.id,
      'combat.turn',
      {
        combatId: state.combat.id,
        sceneId,
        round: state.combat.round,
        combatantId: active?.id ?? null,
        tokenId: token?.id ?? null,
        actorId: token?.actorId ?? null,
        name: token?.name ?? null,
        hidden,
      },
      combatAudience(s, sceneId, hidden),
    );
  }

  async function dtoFor(s: Session, sceneId: number) {
    return combatFor(kit, s.campaign, sceneId, { userId: s.userId, role: s.role });
  }

  // Adiciona tokens ao combate da cena (cria o combate se preciso).
  handle(kit, socket, 'combat:add', CombatAddSchema, gmWrite, async (input, s) => {
    const scene = await loadScene(kit, s.campaign.id, input.sceneId);
    await ctx.db.transaction(async (tx) => {
      await tx.insert(combats).ignore().values({ campaignId: s.campaign.id, sceneId: scene.id });
      const state = (await loadCombatState(tx, { sceneId: scene.id }, true))!;
      const rows = await tx
        .select()
        .from(tokens)
        .where(and(eq(tokens.sceneId, scene.id), inArray(tokens.id, input.tokenIds)));
      const present = new Set(state.combatants.map((c) => c.tokenId));
      let sort = Math.max(-1, ...state.combatants.map((c) => c.sort));
      const fresh = rows.filter((t) => !present.has(t.id));
      if (fresh.length === 0) return;
      await tx.insert(combatants).values(
        fresh.map((t) => ({
          combatId: state.combat.id,
          tokenId: t.id,
          // Quem está na camada do mestre entra oculto.
          hidden: t.layer === 'gm',
          sort: ++sort,
        })),
      );
      await tx
        .update(combats)
        .set({ version: sql`${combats.version} + 1` })
        .where(eq(combats.id, state.combat.id));
    });
    await emitCombat(kit, s.campaign, scene.id);
    return dtoFor(s, scene.id);
  });

  handle(
    kit,
    socket,
    'combat:get',
    CombatSceneSchema,
    { needsCampaign: true },
    async (input, s) => {
      const viewer = { userId: s.userId, role: s.role };
      if (!canSeeScene(input.sceneId, s.campaign.activeSceneId, viewer)) {
        throw notFound('Cena não encontrada');
      }
      return dtoFor(s, input.sceneId);
    },
  );

  handle(kit, socket, 'combatant:remove', CombatantRemoveSchema, gmWrite, async (input, s) => {
    const row = await ctx.db.query.combatants.findFirst({
      where: eq(combatants.id, input.combatantId),
    });
    if (!row) throw notFound('Combatente não encontrado');
    const state = await loadForSession(s, row.combatId);
    await removeCombatant(kit, row.combatId, row.id);
    await emitCombat(kit, s.campaign, state.combat.sceneId);
    return dtoFor(s, state.combat.sceneId);
  });

  handle(kit, socket, 'combatant:update', CombatantUpdateSchema, gmWrite, async (input, s) => {
    const row = await ctx.db.query.combatants.findFirst({
      where: eq(combatants.id, input.combatantId),
    });
    if (!row) throw notFound('Combatente não encontrado');
    const state = await loadForSession(s, row.combatId);
    if (Object.keys(input.patch).length === 0) throw badRequest('Nada para alterar');
    await ctx.db.update(combatants).set(input.patch).where(eq(combatants.id, row.id));
    await ctx.db
      .update(combats)
      .set({ version: sql`${combats.version} + 1` })
      .where(eq(combats.id, row.combatId));
    await emitCombat(kit, s.campaign, state.combat.sceneId);
    return dtoFor(s, state.combat.sceneId);
  });

  handle(kit, socket, 'combat:start', CombatIdSchema, gmWrite, async (input, s) => {
    const sceneId = await ctx.db.transaction(async (tx) => {
      const state = await loadForSession(s, input.combatId, tx);
      if (state.combat.started) throw new AppError(409, 'already_started', 'O combate já começou');
      const move = nextTurn(state.combatants, { round: 0, activeId: null });
      if (move.activeId === null) throw badRequest('Adicione combatentes antes de começar');
      await tx
        .update(combats)
        .set({
          started: true,
          round: move.round,
          activeCombatantId: move.activeId,
          highRound: move.round,
          highOrdinal: move.ordinal,
          version: sql`${combats.version} + 1`,
        })
        .where(eq(combats.id, state.combat.id));
      return state.combat.sceneId;
    });
    await emitCombat(kit, s.campaign, sceneId);
    kit.events.emit(
      s.campaign.id,
      'combat.started',
      { combatId: input.combatId, sceneId },
      combatAudience(s, sceneId),
    );
    await emitTurn(s, sceneId);
    return dtoFor(s, sceneId);
  });

  // Avançar ou voltar. Jogadores só passam a própria vez.
  handle(kit, socket, 'combat:turn', CombatTurnSchema, write, async (input, s) => {
    const viewer = { userId: s.userId, role: s.role };
    const result = await ctx.db.transaction(async (tx) => {
      const state = await loadForSession(s, input.combatId, tx);
      const { combat } = state;
      if (!combat.started) throw badRequest('O combate ainda não começou');
      if (
        combat.round !== input.expectedRound ||
        combat.activeCombatantId !== input.expectedActiveId
      ) {
        throw conflict('O turno já mudou', { current: { round: combat.round } });
      }
      if (s.role !== 'gm') {
        const active = state.combatants.find((c) => c.id === combat.activeCombatantId);
        const sc = await loadSheetContext(
          ctx,
          s.campaign,
          [...state.tokens.values()].map((t) => t.actorId),
          tx,
        );
        if (input.direction !== 'next' || !active || !canAct(state, active, sc, viewer)) {
          throw forbidden('Só o mestre muda o turno de outro combatente');
        }
      }
      const pos = { round: combat.round, activeId: combat.activeCombatantId };
      const move =
        input.direction === 'next'
          ? nextTurn(state.combatants, pos)
          : prevTurn(state.combatants, pos);
      const high = { round: combat.highRound, ordinal: combat.highOrdinal };
      const advances = input.direction === 'next' && beyondHighWater(move, high);
      await tx
        .update(combats)
        .set({
          round: move.round,
          activeCombatantId: move.activeId,
          ...(advances ? { highRound: move.round, highOrdinal: move.ordinal } : {}),
          version: sql`${combats.version} + 1`,
        })
        .where(eq(combats.id, combat.id));

      // Efeitos só contam quando o combate passa de onde já tinha chegado.
      const touched = new Set<number>();
      if (advances) {
        const list = await combatEffects(tx, state);
        const ticks = tickEffects(list, {
          ended: combat.activeCombatantId,
          endedRound: combat.round,
          started: move.activeId,
          newRound: move.newRound,
          present: new Set(state.combatants.filter((c) => !c.defeated).map((c) => c.id)),
        });
        for (const [id, left] of ticks) {
          const e = list.find((x) => x.id === id) as TickEffect & { actorId: number };
          touched.add(e.actorId);
          if (left <= 0) await tx.delete(effects).where(eq(effects.id, id));
          else {
            await tx
              .update(effects)
              .set({ remaining: left, version: sql`${effects.version} + 1` })
              .where(eq(effects.id, id));
          }
        }
      }
      return { sceneId: combat.sceneId, touched };
    });
    await emitCombat(kit, s.campaign, result.sceneId);
    await emitEffectActors(kit, s.campaign, result.touched);
    await emitTurn(s, result.sceneId);
    return dtoFor(s, result.sceneId);
  });

  // Encerrar: o combate some, e com ele os efeitos presos a ele.
  handle(kit, socket, 'combat:end', CombatIdSchema, gmWrite, async (input, s) => {
    const state = await loadForSession(s, input.combatId);
    const bound = await ctx.db
      .select({ actorId: effects.actorId })
      .from(effects)
      .where(eq(effects.combatId, state.combat.id));
    await ctx.db.delete(combats).where(eq(combats.id, state.combat.id));
    await emitCombat(kit, s.campaign, state.combat.sceneId);
    kit.events.emit(
      s.campaign.id,
      'combat.ended',
      { combatId: state.combat.id, sceneId: state.combat.sceneId },
      combatAudience(s, state.combat.sceneId),
    );
    await emitEffectActors(
      kit,
      s.campaign,
      bound.map((b) => b.actorId),
    );
    return null;
  });

  // Iniciativa pelas regras do sistema (RN-060).
  handle(kit, socket, 'combat:rollInitiative', RollInitiativeSchema, write, async (input, s) => {
    const viewer = { userId: s.userId, role: s.role };
    if (s.role !== 'gm' && input.which !== 'mine') {
      throw forbidden('Jogadores só rolam a própria iniciativa');
    }
    const state = await loadForSession(s, input.combatId);
    const sc = await loadSheetContext(
      ctx,
      s.campaign,
      [...state.tokens.values()].map((t) => t.actorId),
    );
    const wanted = new Set(input.combatantIds);
    const chosen = state.combatants.filter((c) => {
      const token = state.tokens.get(c.tokenId)!;
      if (!input.reroll && c.initiative !== null) return false;
      switch (input.which) {
        case 'ids':
          return wanted.has(c.id);
        case 'npcs':
          return !isPartyToken(token, sc);
        case 'all':
          return true;
        case 'mine':
          return canAct(state, c, sc, viewer) && (s.role !== 'gm' || isPartyToken(token, sc));
      }
    });
    if (chosen.length === 0) throw badRequest('Ninguém para rolar');
    const tiebreak = sc.system.state.tiebreak;
    for (const c of chosen) {
      const token = state.tokens.get(c.tokenId)!;
      const actor = token.actorId ? sc.actors.get(token.actorId) : undefined;
      const values: SheetValues = actor ? sheetFor(sc, actor, token).values : {};
      const formula = (actor && sc.system.actorType(actor.type)?.initiative) ?? '1d20';
      let total: number;
      let result;
      try {
        result = roll(
          substituteDiceRefs(formula, (p) => {
            const v = values[p];
            return typeof v === 'boolean' ? (v ? 1 : 0) : v;
          }),
        );
        total = result.total;
      } catch (err) {
        throw badRequest(`Iniciativa de '${token.name}': ${(err as Error).message}`);
      }
      let tb: number | null = null;
      if (tiebreak) {
        try {
          tb = evaluateFormula(tiebreak.replace(/@/g, ''), (p) => {
            const v = values[p];
            return typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 1 : 0) : undefined;
          });
        } catch {
          tb = null;
        }
      }
      await ctx.db
        .update(combatants)
        .set({ initiative: total, tiebreak: tb })
        .where(eq(combatants.id, c.id));
      // Rolagem de quem está oculto (ou na camada do mestre) só o mestre vê.
      const secret = c.hidden || token.layer === 'gm';
      await publishMessage(kit, {
        campaignId: s.campaign.id,
        authorId: s.userId,
        kind: 'roll',
        text: `${token.name}: ${input.locale.startsWith('en') ? 'Initiative' : 'Iniciativa'}`,
        roll: result,
        visibility: secret ? 'gm' : 'public',
        recipients: [],
      });
    }
    await ctx.db
      .update(combats)
      .set({ version: sql`${combats.version} + 1` })
      .where(eq(combats.id, state.combat.id));
    await emitCombat(kit, s.campaign, state.combat.sceneId);
    return dtoFor(s, state.combat.sceneId);
  });
}
