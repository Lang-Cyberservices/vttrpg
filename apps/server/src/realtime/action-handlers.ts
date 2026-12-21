/**
 * Ações declarativas da ficha (RN-102) e valores da ficha em rolagens.
 * Tudo roda no servidor: rolagens oficiais (RN-056) e alterações gravadas
 * com as mesmas regras de posse e visibilidade da edição manual.
 */
import { DiceSyntaxError, roll, type RollResult } from '@vttrpg/dice';
import { FormulaError, evaluateFormula } from '@vttrpg/formula';
import {
  ApplyDamageSchema,
  DiceTextError,
  RunActionSchema,
  SheetError,
  UnknownRefError,
  interpolate,
  localize,
  projectSheet,
  sheetPaths,
  substituteDiceRefs,
  validateSheetChanges,
  type ActionDef,
  type ApplyDamageResultDto,
  type ChangeDto,
  type ItemTypeView,
  type MessageVisibility,
  type RunActionResultDto,
  type SheetValue,
  type SheetValues,
  type SheetView,
} from '@vttrpg/shared';
import { and, eq, sql } from 'drizzle-orm';
import { items, tokens } from '../db/schema.js';
import { AppError, badRequest, forbidden, notFound } from '../http/errors.js';
import { itemValues, loadSheetContext, sheetFor, type ItemRow } from '../services/actors.js';
import { assertSystemWritable } from '../services/systems.js';
import { publishMessage } from './chat-publish.js';
import { emitActorChange, emitActorTokens } from './emit.js';
import { handle, type Kit, type Session } from './kit.js';
import {
  assertWritablePaths,
  loadSheetTarget,
  storedValues,
  viewFor,
  writeSheet,
  type SheetTarget,
} from './sheet-target.js';
import type { IoSocket } from './types.js';

/** Troca `@campo` pelos valores que quem rola pode ver na ficha (texto de dados também). */
export async function expandRefs(
  kit: Kit,
  s: Session,
  expression: string,
  ref: { actorId?: number; tokenId?: number },
): Promise<string> {
  if (!expression.includes('@')) return expression;
  if (!ref.actorId && !ref.tokenId) {
    throw badRequest('Escolha uma ficha para usar @campos na rolagem');
  }
  const target = await loadSheetTarget(kit, s, ref);
  const values = viewFor(target, s).values;
  try {
    return substituteDiceRefs(expression, (p) => {
      const v = values[p];
      return typeof v === 'boolean' ? (v ? 1 : 0) : v;
    });
  } catch (err) {
    if (err instanceof UnknownRefError || err instanceof DiceTextError) {
      throw badRequest(err.message);
    }
    throw err;
  }
}

function rollOrThrow(expression: string): RollResult {
  try {
    return roll(expression);
  } catch (err) {
    if (err instanceof DiceSyntaxError || err instanceof RangeError) throw badRequest(err.message);
    throw err;
  }
}

export interface ActionOptions {
  locale: string;
  visibility: 'public' | 'gm' | 'blind';
  /** Item que dispara a ação (`_item.*` e `consume`). */
  item?: { row: ItemRow; type: ItemTypeView };
  /** Dano ou cura aplicados (`_amount`). */
  amount?: number;
}

/**
 * Executa uma ação sobre um alvo já autorizado: rola, calcula, gasta o item,
 * grava a ficha e publica as mensagens, nesta ordem (se gastar falhar, nada
 * é gravado nem publicado).
 */
export async function executeAction(
  kit: Kit,
  s: Session,
  target: SheetTarget,
  action: ActionDef,
  opts: ActionOptions,
): Promise<RunActionResultDto> {
  const visibility = s.role === 'observer' ? 'gm' : opts.visibility;
  const name = target.token?.name || target.actor.name;
  const run = new ActionRun(target, s, target.sc.system.state.settings, opts);
  const messages: { text: string | null; roll: RollResult | null }[] = [];
  const rolls: RunActionResultDto['rolls'] = [];
  let consume = 0;

  try {
    for (const step of action.steps) {
      if (step.type === 'roll') {
        const expr = substituteDiceRefs(step.formula, (p) => run.diceRef(p));
        const result = rollOrThrow(expr);
        run.lastRoll = result.total;
        const label = localize(step.label ?? action.label, opts.locale);
        const title = opts.item ? `${name}: ${opts.item.row.name} — ${label}` : `${name}: ${label}`;
        rolls.push({ label, total: result.total });
        messages.push({ text: title, roll: result });
      } else if (step.type === 'modify') {
        run.modify(step);
      } else if (step.type === 'consume') {
        consume += Math.max(0, Math.floor(evaluateFormula(step.amount, (p) => run.get(p))));
      } else {
        const text = interpolate(localize(step.text, opts.locale), (p) =>
          p === 'name' ? name : p === 'item' ? opts.item?.row.name : run.value(p),
        );
        messages.push({ text, roll: null });
      }
    }
  } catch (err) {
    if (
      err instanceof UnknownRefError ||
      err instanceof FormulaError ||
      err instanceof DiceTextError
    ) {
      throw badRequest(`Ação '${action.id}': ${err.message}`);
    }
    throw err;
  }

  const changes = run.pendingChanges();
  let validated: Record<string, SheetValue | null> = {};
  if (changes.length) {
    try {
      validated = validateSheetChanges(
        target.cfg,
        Object.fromEntries(changes.map((c) => [c.path, c.to])),
        { allowNull: false },
      );
    } catch (err) {
      if (err instanceof SheetError) throw badRequest(err.message, { path: err.path });
      throw err;
    }
    assertWritablePaths(target, s, Object.keys(validated));
  }

  if (consume > 0) {
    if (!opts.item) throw badRequest("'consume' só existe em ações de item");
    if (target.token) throw forbidden('Itens pertencem ao modelo: use a ficha do ator para gastar');
    await consumeItem(kit, s, opts.item.row.id, opts.item.type, consume);
  }
  if (changes.length) {
    await writeSheet(kit, s, target, validated);
  } else if (consume > 0) {
    const after = await loadSheetContext(kit.ctx, s.campaign, [target.actor.id]);
    await emitActorChange(kit, s.campaign.id, target.actor.id, target.sc, after);
    await emitActorTokens(kit, s.campaign, target.actor.id, after);
  }
  for (const m of messages) {
    await publishMessage(kit, {
      campaignId: s.campaign.id,
      authorId: s.userId,
      kind: m.roll ? 'roll' : 'text',
      text: m.text,
      roll: m.roll,
      visibility: m.roll ? visibility : visibility === 'public' ? 'public' : 'gm',
      recipients: [],
    });
  }
  return { rolls, changes };
}

/** Gasta unidades de um item com a linha travada (RN-044). */
async function consumeItem(
  kit: Kit,
  s: Session,
  itemId: number,
  type: ItemTypeView,
  amount: number,
): Promise<void> {
  await kit.ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(items)
      .where(and(eq(items.id, itemId), eq(items.campaignId, s.campaign.id)))
      .for('update');
    if (!row) throw notFound('Item não encontrado');
    if (row.quantity < amount) {
      throw new AppError(409, 'not_enough', `Não há '${row.name}' suficiente`);
    }
    const left = row.quantity - amount;
    if (left === 0 && type.deleteWhenEmpty) {
      await tx.delete(items).where(eq(items.id, itemId));
    } else {
      await tx
        .update(items)
        .set({ quantity: left, version: sql`${items.version} + 1` })
        .where(eq(items.id, itemId));
    }
  });
}

export function registerActionHandlers(kit: Kit, socket: IoSocket): void {
  handle(
    kit,
    socket,
    'action:run',
    RunActionSchema,
    { needsCampaign: true, write: true },
    async (input, s): Promise<RunActionResultDto> => {
      const target = await loadSheetTarget(kit, s, input);
      // Agir pelo personagem é coisa de dono (o mestre é dono de tudo).
      if (target.level !== 'owner') throw forbidden('Só donos usam as ações da ficha');
      const system = target.sc.system;
      assertSystemWritable(system);
      const action = system
        .actorType(target.actor.type)
        ?.actions.find((a) => a.id === input.actionId);
      if (!action) throw badRequest('Ação desconhecida para este tipo de ator');
      return executeAction(kit, s, target, action, input);
    },
  );

  // Dano e cura definidos pelo sistema (RN-066). O mestre aplica em qualquer
  // token; jogadores, só nos tokens de que são donos.
  handle(
    kit,
    socket,
    'damage:apply',
    ApplyDamageSchema,
    { needsCampaign: true, write: true },
    async (input, s): Promise<ApplyDamageResultDto> => {
      const amount = input.half ? Math.floor(input.amount / 2) : input.amount;
      const results: ApplyDamageResultDto['results'] = [];
      for (const tokenId of new Set(input.tokenIds)) {
        try {
          const target = await loadSheetTarget(kit, s, { tokenId });
          if (target.level !== 'owner') throw forbidden('Você não é dono deste token');
          assertSystemWritable(target.sc.system);
          const type = target.sc.system.actorType(target.actor.type);
          const action = input.kind === 'damage' ? type?.damage : type?.healing;
          if (!action) throw badRequest('O sistema não define isso para este tipo de ator');
          await executeAction(kit, s, target, action, {
            locale: input.locale,
            visibility: 'public',
            amount,
          });
          const token = target.token ?? (await loadTokenRow(kit, tokenId));
          const name = token?.name || target.actor.name;
          // Nome escondido dos jogadores: a mensagem vai só para o mestre.
          const hidesName = token && (token.displayName === 'owner' || token.displayName === 'gm');
          await publishMessage(kit, {
            campaignId: s.campaign.id,
            authorId: s.userId,
            kind: 'text',
            text: damageText(input.locale, input.kind, name, amount),
            roll: null,
            visibility: (hidesName ? 'gm' : 'public') as MessageVisibility,
            recipients: [],
          });
          results.push({ tokenId, amount, ok: true });
        } catch (err) {
          if (!(err instanceof AppError) || input.tokenIds.length === 1) throw err;
          results.push({ tokenId, amount, ok: false, error: err.message });
        }
      }
      return { results };
    },
  );
}

function loadTokenRow(kit: Kit, tokenId: number) {
  return kit.ctx.db.query.tokens.findFirst({ where: eq(tokens.id, tokenId) });
}

function damageText(locale: string, kind: 'damage' | 'healing', name: string, n: number) {
  const en = locale.startsWith('en');
  if (kind === 'damage') return en ? `${name} takes ${n} damage` : `${name} sofreu ${n} de dano`;
  return en ? `${name} heals ${n}` : `${name} recuperou ${n}`;
}

/** Valor editável de um caminho: o base, se modificado; senão, o próprio valor. */
function baseOf(view: SheetView, path: string): SheetValue | undefined {
  return view.base && Object.hasOwn(view.base, path) ? view.base[path] : view.values[path];
}

/**
 * Estado de uma execução. Fórmulas leem os valores finais (com itens e
 * efeitos); `modify` altera o valor base, para um bônus de item nunca ser
 * gravado na ficha.
 */
class ActionRun {
  lastRoll = 0;
  private readonly stored: SheetValues;
  private view: SheetView;
  private readonly original: SheetView;
  private readonly visible: Set<string>;
  private readonly itemValues: SheetValues;

  constructor(
    private readonly target: SheetTarget,
    private readonly session: Session,
    private readonly settings: Record<string, SheetValue>,
    private readonly opts: ActionOptions,
  ) {
    this.stored = { ...storedValues(target) };
    this.view = this.compute();
    this.visible = new Set(Object.keys(this.view.values));
    this.original = this.view;
    this.itemValues = opts.item ? itemValues(opts.item.type, opts.item.row.data) : {};
  }

  private compute(): SheetView {
    const t = this.target;
    const full = sheetFor(t.sc, t.actor, t.token, this.stored);
    return projectSheet(t.cfg, full, t.level, this.session.role === 'gm');
  }

  value(path: string): SheetValue | undefined {
    return this.visible.has(path) ? this.view.values[path] : undefined;
  }

  /** Valor para `@campo` numa rolagem: números e textos de dados. */
  diceRef(path: string): number | string | undefined {
    const raw = this.raw(path);
    return typeof raw === 'boolean' ? (raw ? 1 : 0) : raw;
  }

  private raw(path: string): SheetValue | undefined {
    if (path === '_roll') return this.lastRoll;
    if (path === '_amount') return this.opts.amount;
    if (path.startsWith('_cfg.')) return this.settings[path.slice(5)];
    if (path.startsWith('_item.')) return this.itemValues[path.slice(6)];
    return this.value(path);
  }

  get(path: string): number | undefined {
    const v = this.raw(path);
    return typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 1 : 0) : undefined;
  }

  modify(step: {
    path: string;
    op: 'add' | 'sub' | 'set';
    value: string;
    min?: string;
    max?: string;
  }): void {
    const info = sheetPaths(this.target.cfg).get(step.path);
    if (!info || info.kind !== 'number' || info.derived || !this.visible.has(step.path)) {
      throw new FormulaError(`'${step.path}' não pode ser alterado`);
    }
    const resolve = (p: string) => this.get(p);
    const amount = evaluateFormula(step.value, resolve);
    const base = baseOf(this.view, step.path);
    const current = typeof base === 'number' ? base : 0;
    let next = step.op === 'set' ? amount : step.op === 'add' ? current + amount : current - amount;
    if (step.min !== undefined) next = Math.max(next, evaluateFormula(step.min, resolve));
    if (step.max !== undefined) next = Math.min(next, evaluateFormula(step.max, resolve));
    this.stored[step.path] = next;
    // Recalcula derivados e modificadores para os passos seguintes.
    this.view = this.compute();
  }

  pendingChanges(): ChangeDto[] {
    const out: ChangeDto[] = [];
    for (const [path, info] of sheetPaths(this.target.cfg)) {
      if (info.derived || !this.visible.has(path)) continue;
      const from = baseOf(this.original, path);
      const to = baseOf(this.view, path);
      if (to !== undefined && from !== to) out.push({ path, from: from ?? null, to });
    }
    return out;
  }
}
