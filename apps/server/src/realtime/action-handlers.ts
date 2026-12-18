/**
 * Ações declarativas da ficha (RN-102) e valores da ficha em rolagens.
 * Tudo roda no servidor: rolagens oficiais (RN-056) e alterações gravadas
 * com as mesmas regras de posse e visibilidade da edição manual.
 */
import { DiceSyntaxError, roll, type RollResult } from '@vttrpg/dice';
import { FormulaError, evaluateFormula } from '@vttrpg/formula';
import {
  RunActionSchema,
  SheetError,
  UnknownRefError,
  computeSheet,
  interpolate,
  localize,
  sheetPaths,
  substituteDiceRefs,
  validateSheetChanges,
  type ChangeDto,
  type RunActionResultDto,
  type SheetValue,
  type SheetValues,
} from '@vttrpg/shared';
import { badRequest, forbidden } from '../http/errors.js';
import { assertSystemWritable } from '../services/systems.js';
import { publishMessage } from './chat-publish.js';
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

/** Números da ficha (sim/não vira 1/0) para fórmulas e `@campo`. */
function numericScope(values: SheetValues): Map<string, number> {
  const out = new Map<string, number>();
  for (const [k, v] of Object.entries(values)) {
    if (typeof v === 'number') out.set(k, v);
    else if (typeof v === 'boolean') out.set(k, v ? 1 : 0);
  }
  return out;
}

/** Troca `@campo` pelos valores que quem rola pode ver na ficha. */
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
  const scope = numericScope(viewFor(target, s).values);
  try {
    return substituteDiceRefs(expression, (p) => scope.get(p));
  } catch (err) {
    if (err instanceof UnknownRefError) throw badRequest(err.message);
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

      const visibility = s.role === 'observer' ? 'gm' : input.visibility;
      const name = target.token?.name || target.actor.name;
      const settings = system.state.settings;
      const run = new ActionRun(target, s, settings);
      const messages: { text: string | null; roll: RollResult | null }[] = [];
      const rolls: RunActionResultDto['rolls'] = [];

      try {
        for (const step of action.steps) {
          if (step.type === 'roll') {
            const expr = substituteDiceRefs(step.formula, (p) => run.get(p));
            const result = rollOrThrow(expr);
            run.lastRoll = result.total;
            const label = localize(step.label ?? action.label, input.locale);
            rolls.push({ label, total: result.total });
            messages.push({ text: `${name}: ${label}`, roll: result });
          } else if (step.type === 'modify') {
            run.modify(step);
          } else {
            const text = interpolate(localize(step.text, input.locale), (p) =>
              p === 'name' ? name : run.value(p),
            );
            messages.push({ text, roll: null });
          }
        }
      } catch (err) {
        if (err instanceof UnknownRefError || err instanceof FormulaError) {
          throw badRequest(`Ação '${action.id}': ${err.message}`);
        }
        throw err;
      }

      const changes = run.pendingChanges();
      if (changes.length) {
        let validated;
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
        await writeSheet(kit, s, target, validated);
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
    },
  );
}

/** Estado de uma execução: valores visíveis, alterações e o último `_roll`. */
class ActionRun {
  lastRoll = 0;
  private readonly stored: SheetValues;
  private values: SheetValues;
  private readonly original: SheetValues;
  private readonly visible: Set<string>;

  constructor(
    private readonly target: SheetTarget,
    session: Session,
    private readonly settings: Record<string, SheetValue>,
  ) {
    this.stored = { ...storedValues(target) };
    const view = viewFor(target, session);
    this.visible = new Set(Object.keys(view.values));
    this.values = view.values;
    this.original = { ...view.values };
  }

  value(path: string): SheetValue | undefined {
    return this.visible.has(path) ? this.values[path] : undefined;
  }

  get(path: string): number | undefined {
    if (path === '_roll') return this.lastRoll;
    if (path.startsWith('_cfg.')) {
      const v = this.settings[path.slice(5)];
      return typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 1 : 0) : undefined;
    }
    const v = this.value(path);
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
    const current = this.get(step.path) ?? 0;
    let next = step.op === 'set' ? amount : step.op === 'add' ? current + amount : current - amount;
    if (step.min !== undefined) next = Math.max(next, evaluateFormula(step.min, resolve));
    if (step.max !== undefined) next = Math.min(next, evaluateFormula(step.max, resolve));
    this.stored[step.path] = next;
    // Recalcula derivados para os passos seguintes verem o efeito.
    const all = computeSheet(this.target.cfg, this.stored).values;
    this.values = Object.fromEntries(
      Object.entries(all).filter(([k]) => this.visible.has(k)),
    ) as SheetValues;
  }

  pendingChanges(): ChangeDto[] {
    const out: ChangeDto[] = [];
    for (const [path, to] of Object.entries(this.values)) {
      const info = sheetPaths(this.target.cfg).get(path);
      if (!info || info.derived) continue;
      const from = this.original[path];
      if (from !== to) out.push({ path, from: from ?? null, to });
    }
    return out;
  }
}
