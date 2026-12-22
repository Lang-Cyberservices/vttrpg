import type { FastifyBaseLogger } from 'fastify';
import type { z } from 'zod';
import type { Ack, CampaignRole } from '@vttrpg/shared';
import type { AppContext } from '../context.js';
import type { EventBus } from '../modules/events.js';
import type { ModuleRuntime } from '../modules/runtime.js';
import { AppError, badRequest, unauthorized } from '../http/errors.js';
import { assertWritable, requireMember, type CampaignRow } from '../services/membership.js';
import { rooms, type IoServer, type IoSocket } from './types.js';

export interface Session {
  userId: number;
  campaign: CampaignRow;
  role: CampaignRole;
}

export interface Kit {
  ctx: AppContext;
  io: IoServer;
  log: FastifyBaseLogger;
  /**
   * Operações registradas por `handle()`, para `dispatch()`: módulos, macros
   * com script e a API HTTP v1 usam as mesmas funções e regras do socket.
   */
  ops: Map<string, Operation>;
  /** Eventos do núcleo para módulos, automações e a API (RN-112). */
  events: EventBus;
  /** Módulos de servidor em execução neste processo. */
  modules: ModuleRuntime;
}

export interface OperationOpts {
  needsCampaign: boolean;
  write?: boolean;
  gmOnly?: boolean;
}

export interface Operation {
  schema: z.ZodType;
  opts: OperationOpts;
  fn: (input: unknown, session: Session) => Promise<unknown>;
}

/** Operações que dependem da conexão (salas, presença) e não podem ser chamadas fora dela. */
const SOCKET_ONLY = new Set(['campaign:join', 'ruler', 'ping']);

/**
 * Executa uma operação registrada fora do socket, como `userId` na campanha:
 * mesma validação, mesmas regras de papel e escrita, mesma função. O papel é
 * relido do banco a cada chamada, como no socket.
 */
export async function dispatch(
  kit: Kit,
  event: string,
  payload: unknown,
  who: { userId: number; campaignId: number },
): Promise<unknown> {
  const op = SOCKET_ONLY.has(event) ? undefined : kit.ops.get(event);
  if (!op) throw badRequest(`Operação desconhecida '${event}'`);
  const parsed = op.schema.safeParse(payload ?? {});
  if (!parsed.success) throw badRequest('Dados inválidos', parsed.error.issues);
  const { campaign, role } = await requireMember(kit.ctx.db, who.campaignId, who.userId);
  if (op.opts.write) assertWritable(campaign);
  if (op.opts.gmOnly && role !== 'gm') throw new AppError(403, 'forbidden', 'Apenas o mestre');
  return op.fn(parsed.data, { userId: who.userId, campaign, role });
}

const WINDOW_MS = 5_000;
const MAX_EVENTS_PER_WINDOW = 100;

/**
 * Registra um evento com ack, validação Zod, limite de taxa e tradução de
 * erros. Papel e estado da campanha são relidos do banco a cada evento: se o
 * mestre rebaixar ou remover alguém, vale na hora (RN-006).
 */
export function handle<S extends z.ZodType, R>(
  kit: Kit,
  socket: IoSocket,
  event: string,
  schema: S,
  opts: OperationOpts,
  fn: (input: z.output<S>, session: Session) => Promise<R>,
): void {
  if (!kit.ops.has(event)) {
    kit.ops.set(event, { schema, opts, fn: fn as Operation['fn'] });
  }
  socket.on(event, async (payload: unknown, ack?: (res: Ack<R>) => void) => {
    const reply = typeof ack === 'function' ? ack : () => undefined;
    try {
      if (!allowEvent(socket)) {
        throw new AppError(429, 'too_many_requests', 'Muitas ações em pouco tempo');
      }
      const parsed = schema.safeParse(payload ?? {});
      if (!parsed.success) throw badRequest('Dados inválidos', parsed.error.issues);

      let session: Session;
      if (opts.needsCampaign) {
        const campaignId = socket.data.campaignId;
        if (!campaignId) throw badRequest('Entre numa campanha primeiro (campaign:join)');
        const { campaign, role } = await requireMember(kit.ctx.db, campaignId, socket.data.userId);
        socket.data.role = role;
        if (opts.write) assertWritable(campaign);
        if (opts.gmOnly && role !== 'gm') throw new AppError(403, 'forbidden', 'Apenas o mestre');
        session = { userId: socket.data.userId, campaign, role };
      } else {
        if (!socket.data.userId) throw unauthorized();
        session = { userId: socket.data.userId, campaign: null!, role: null! };
      }
      reply({ ok: true, data: await fn(parsed.data, session) });
    } catch (err) {
      if (err instanceof AppError) {
        const details = err.details as { current?: unknown } | undefined;
        reply({
          ok: false,
          error: err.code,
          message: err.message,
          ...(details?.current !== undefined ? { current: details.current } : {}),
        });
      } else {
        kit.log.error({ err, event }, 'erro em evento de socket');
        reply({ ok: false, error: 'internal', message: 'Erro interno' });
      }
    }
  });
}

function allowEvent(socket: IoSocket): boolean {
  const now = Date.now();
  const bucket = ((socket as unknown as { _rate?: { start: number; count: number } })._rate ??= {
    start: now,
    count: 0,
  });
  if (now - bucket.start > WINDOW_MS) {
    bucket.start = now;
    bucket.count = 0;
  }
  return ++bucket.count <= MAX_EVENTS_PER_WINDOW;
}

/** Sala que deve receber eventos de uma cena: todos se ativa, só mestres se não. */
export function sceneAudience(campaign: CampaignRow, sceneId: number): string {
  return campaign.activeSceneId === sceneId ? rooms.campaign(campaign.id) : rooms.gm(campaign.id);
}
