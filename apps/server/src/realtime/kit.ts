import type { FastifyBaseLogger } from 'fastify';
import type { z } from 'zod';
import type { Ack, CampaignRole, TokenDto } from '@vttrpg/shared';
import type { AppContext } from '../context.js';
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
  opts: { needsCampaign: boolean; write?: boolean; gmOnly?: boolean },
  fn: (input: z.output<S>, session: Session) => Promise<R>,
): void {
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

/**
 * Distribui a mudança de um token respeitando a camada do mestre e a cena
 * ativa (RN-005/RN-073). Mestres recebem tudo; jogadores só o que podem ver.
 */
export function emitTokenChange(
  io: IoServer,
  campaign: CampaignRow,
  sceneId: number,
  before: TokenDto | null,
  after: TokenDto | null,
): void {
  const gmRoom = rooms.gm(campaign.id);
  if (after) io.to(gmRoom).emit(before ? 'token:updated' : 'token:created', { token: after });
  else if (before) io.to(gmRoom).emit('token:deleted', { sceneId, tokenId: before.id });

  if (campaign.activeSceneId !== sceneId) return;
  const players = io.to(rooms.campaign(campaign.id)).except(gmRoom);
  const visibleBefore = !!before && before.layer !== 'gm';
  const visibleAfter = !!after && after.layer !== 'gm';
  if (visibleAfter) {
    players.emit(visibleBefore ? 'token:updated' : 'token:created', { token: after! });
  } else if (visibleBefore) {
    players.emit('token:deleted', { sceneId, tokenId: before!.id });
  }
}

/** Sala que deve receber eventos de uma cena: todos se ativa, só mestres se não. */
export function sceneAudience(campaign: CampaignRow, sceneId: number): string {
  return campaign.activeSceneId === sceneId ? rooms.campaign(campaign.id) : rooms.gm(campaign.id);
}
