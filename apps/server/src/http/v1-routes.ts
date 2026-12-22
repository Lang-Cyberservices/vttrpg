/**
 * API pública HTTP v1 (RN-110, RN-115), para ferramentas externas com token
 * pessoal (`Authorization: Bearer vtt_…`). As chamadas usam o mesmo catálogo
 * dos módulos e passam por `dispatch`: valem as permissões do dono do token,
 * limitadas pelos escopos e, se houver, pela campanha do token.
 */
import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import {
  API_VERSION,
  CORE_VERSION,
  PUBLIC_API,
  PUBLIC_API_NAMES,
  isPublicApiName,
  messageAccess,
  scopeAllows,
  type CampaignRole,
} from '@vttrpg/shared';
import type { AppContext } from '../context.js';
import { campaignMembers, campaigns, users } from '../db/schema.js';
import { eventChannel, type BusEvent } from '../modules/events.js';
import { resolveToken, type ApiTokenRow } from '../services/api-tokens.js';
import { getRole } from '../services/membership.js';
import { AppError, forbidden, notFound, parse, unauthorized } from './errors.js';

const RATE_PER_MINUTE = 60;

declare module 'fastify' {
  interface FastifyRequest {
    apiToken: ApiTokenRow | null;
  }
}

const CampaignParams = z.object({ id: z.coerce.number().int().positive() });
const CallParams = CampaignParams.extend({ name: z.string().max(40) });

export function registerV1Routes(app: FastifyInstance, ctx: AppContext): void {
  app.decorateRequest('apiToken', null);

  async function auth(req: FastifyRequest): Promise<ApiTokenRow> {
    const header = req.headers.authorization;
    const m = header ? /^Bearer\s+(\S+)$/i.exec(header) : null;
    const token = m ? await resolveToken(ctx, m[1]!) : null;
    if (!token) throw unauthorized('Token ausente, inválido, vencido ou revogado');
    const key = `vtt-rl:tok:${token.id}:${Math.floor(Date.now() / 60_000)}`;
    const count = await ctx.redis
      .multi()
      .incr(key)
      .expire(key, 120)
      .exec()
      .then((r) => Number(r?.[0]?.[1] ?? 0))
      .catch(() => 0);
    if (count > RATE_PER_MINUTE) {
      throw new AppError(
        429,
        'too_many_requests',
        `Limite de ${RATE_PER_MINUTE} chamadas por minuto`,
      );
    }
    req.apiToken = token;
    return token;
  }

  async function campaignFor(token: ApiTokenRow, campaignId: number): Promise<CampaignRole> {
    if (token.campaignId !== null && token.campaignId !== campaignId) {
      throw forbidden('Este token vale só para outra campanha');
    }
    const role = await getRole(ctx.db, campaignId, token.userId);
    if (!role) throw notFound('Campanha não encontrada');
    return role;
  }

  app.get('/v1', async () => ({
    apiVersion: API_VERSION,
    coreVersion: CORE_VERSION,
    calls: PUBLIC_API_NAMES.map((name) => ({ name, scope: PUBLIC_API[name].scope })),
  }));

  app.get('/v1/me', async (req) => {
    const token = await auth(req);
    const user = (await ctx.db.query.users.findFirst({ where: eq(users.id, token.userId) }))!;
    return {
      id: user.id,
      displayName: user.displayName,
      token: { name: token.name, scopes: token.scopes, campaignId: token.campaignId },
    };
  });

  app.get('/v1/campaigns', async (req) => {
    const token = await auth(req);
    const rows = await ctx.db
      .select({ campaign: campaigns, role: campaignMembers.role })
      .from(campaignMembers)
      .innerJoin(campaigns, eq(campaigns.id, campaignMembers.campaignId))
      .where(eq(campaignMembers.userId, token.userId))
      .orderBy(asc(campaigns.name));
    return rows
      .filter((r) => token.campaignId === null || r.campaign.id === token.campaignId)
      .map((r) => ({
        id: r.campaign.id,
        name: r.campaign.name,
        role: r.role,
        systemId: r.campaign.systemId,
        status: r.campaign.status,
        activeSceneId: r.campaign.activeSceneId,
      }));
  });

  app.post('/v1/campaigns/:id/call/:name', async (req) => {
    const token = await auth(req);
    const { id, name } = parse(CallParams, req.params);
    if (!isPublicApiName(name)) throw notFound(`'${name}' não faz parte da API pública`);
    if (!scopeAllows(token.scopes, name)) {
      throw forbidden(`'${name}' exige o escopo '${PUBLIC_API[name].scope}'`);
    }
    await campaignFor(token, id);
    if (!ctx.realtime) throw new AppError(503, 'unavailable', 'Tempo real indisponível');
    const data = await ctx.realtime.dispatch(PUBLIC_API[name].op, req.body ?? {}, {
      userId: token.userId,
      campaignId: id,
    });
    return { data: data ?? null };
  });

  // Eventos da campanha em tempo real (Server-Sent Events), só o que o dono
  // do token veria: chat e rolagens conforme a visibilidade, combate da cena
  // ativa; eventos de atores e tokens só para mestres.
  const hub = new EventHub(ctx);
  app.addHook('onClose', async () => hub.close());

  app.get('/v1/campaigns/:id/events', async (req, reply) => {
    const token = await auth(req);
    const { id } = parse(CampaignParams, req.params);
    if (!token.scopes.includes('read')) throw forbidden("Eventos exigem o escopo 'read'");
    let role = await campaignFor(token, id);
    stream(reply, req, async (send, onClose) => {
      const off = hub.subscribe(id, (event) => {
        const out = project(event, { userId: token.userId, role });
        if (out) send(event.name, out);
      });
      // Papel e token são conferidos de novo a cada 30 s (rebaixado ou revogado, para).
      const timer = setInterval(() => {
        void (async () => {
          const still = await resolveTokenById(ctx, token);
          const r = still ? await getRole(ctx.db, id, token.userId) : null;
          if (!r) {
            reply.raw.end();
            return;
          }
          role = r;
          reply.raw.write(': ping\n\n');
        })().catch(() => reply.raw.end());
      }, 30_000);
      onClose(() => {
        clearInterval(timer);
        off();
      });
    });
  });
}

async function resolveTokenById(ctx: AppContext, token: ApiTokenRow): Promise<boolean> {
  const row = await ctx.db.query.apiTokens.findFirst({
    where: (t, { eq: eq_ }) => eq_(t.id, token.id),
  });
  return !!row && !row.revokedAt && (!row.expiresAt || row.expiresAt.getTime() > Date.now());
}

function stream(
  reply: FastifyReply,
  req: FastifyRequest,
  start: (
    send: (event: string, data: unknown) => void,
    onClose: (fn: () => void) => void,
  ) => Promise<void>,
): void {
  reply.hijack();
  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  reply.raw.write(': ok\n\n');
  const send = (event: string, data: unknown) =>
    reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  void start(send, (fn) => req.raw.on('close', fn));
}

/** O evento como o dono do token pode vê-lo, ou null. */
export function project(
  event: BusEvent,
  viewer: { userId: number; role: CampaignRole },
): Record<string, unknown> | null {
  const a = event.audience;
  if (a.kind === 'gm' && viewer.role !== 'gm') return null;
  if (a.kind === 'message') {
    const access = messageAccess(a, viewer);
    if (access === 'none') return null;
    if (access === 'redacted' && event.name === 'roll.made') {
      const rest: Record<string, unknown> = { ...(event.data as Record<string, unknown>) };
      delete rest.total;
      delete rest.dice;
      return { ...rest, redacted: true, at: event.at };
    }
  }
  return { ...(event.data as Record<string, unknown>), at: event.at };
}

/** Uma assinatura Redis por processo, repartida entre as conexões SSE. */
class EventHub {
  private sub: Redis | null = null;
  private readonly listeners = new Map<number, Set<(e: BusEvent) => void>>();

  constructor(private readonly ctx: AppContext) {}

  subscribe(campaignId: number, fn: (e: BusEvent) => void): () => void {
    this.ensure();
    let set = this.listeners.get(campaignId);
    if (!set) {
      set = new Set();
      this.listeners.set(campaignId, set);
      void this.sub!.subscribe(eventChannel(this.ctx.config.NODE_ENV, campaignId));
    }
    set.add(fn);
    return () => {
      set.delete(fn);
      if (set.size === 0) {
        this.listeners.delete(campaignId);
        void this.sub?.unsubscribe(eventChannel(this.ctx.config.NODE_ENV, campaignId));
      }
    };
  }

  private ensure(): void {
    if (this.sub) return;
    this.sub = this.ctx.redis.duplicate({ enableOfflineQueue: true });
    this.sub.on('error', () => undefined);
    this.sub.on('message', (channel: string, raw: string) => {
      const id = Number(channel.split(':').pop());
      const set = this.listeners.get(id);
      if (!set) return;
      let event: BusEvent;
      try {
        event = JSON.parse(raw) as BusEvent;
      } catch {
        return;
      }
      for (const fn of set) fn(event);
    });
  }

  close(): void {
    this.sub?.disconnect();
    this.sub = null;
    this.listeners.clear();
  }
}
