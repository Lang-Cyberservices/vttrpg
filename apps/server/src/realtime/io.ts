import { createAdapter } from '@socket.io/redis-adapter';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { Server } from 'socket.io';
import { SESSION_COOKIE } from '../auth/sessions.js';
import type { AppContext } from '../context.js';
import { campaigns, users } from '../db/schema.js';
import { readCookie } from '../http/cookies.js';
import { getRole } from '../services/membership.js';
import { presenceList, registerCampaignHandlers } from './campaign-handlers.js';
import { registerChatHandlers } from './chat-handlers.js';
import { dispatch, type Kit } from './kit.js';
import { registerSceneHandlers } from './scene-handlers.js';
import { registerTokenHandlers } from './token-handlers.js';
import { registerActionHandlers } from './action-handlers.js';
import { registerActorHandlers } from './actor-handlers.js';
import { registerGeometryHandlers } from './geometry-handlers.js';
import { registerCombatHandlers } from './combat-handlers.js';
import { registerInventoryHandlers } from './inventory-handlers.js';
import { registerCompendiumHandlers } from './compendium-handlers.js';
import { registerJournalHandlers } from './journal-handlers.js';
import { registerMacroHandlers } from './macro-handlers.js';
import { registerModuleHandlers } from './module-handlers.js';
import { startEffectSweeper } from './effect-sweeper.js';
import { EventBus } from '../modules/events.js';
import { startAutomations } from '../modules/automations.js';
import { ModuleRuntime } from '../modules/runtime.js';
import { emitSceneVisibility, emitSystemUpdated } from './emit.js';
import { rooms, type IoServer, type IoSocket } from './types.js';

/**
 * Socket.IO no mesmo servidor HTTP do Fastify. O adapter Redis permite rodar
 * vários processos atrás de um balanceador (serviço central).
 */
export async function attachRealtime(app: FastifyInstance, ctx: AppContext): Promise<IoServer> {
  const pub = new Redis(ctx.config.REDIS_URL, { lazyConnect: true });
  const sub = pub.duplicate();
  await Promise.all([pub.connect(), sub.connect()]);

  const io: IoServer = new Server(app.server, {
    path: '/socket.io',
    serveClient: false,
    cors: { origin: ctx.config.WEB_ORIGIN, credentials: true },
    // Prefixo por ambiente: dev e testes podem dividir o mesmo Redis sem cruzar eventos.
    adapter: createAdapter(pub, sub, { key: `vtt-io:${ctx.config.NODE_ENV}` }),
    maxHttpBufferSize: 256 * 1024,
  });

  // Autenticação pelo mesmo cookie de sessão do HTTP.
  io.use(async (socket, next) => {
    try {
      const token = readCookie(socket.handshake.headers.cookie, SESSION_COOKIE);
      const userId = await ctx.sessions.resolve(token);
      if (!userId) return next(new Error('unauthorized'));
      const user = await ctx.db.query.users.findFirst({ where: eq(users.id, userId) });
      if (!user) return next(new Error('unauthorized'));
      socket.data.userId = user.id;
      socket.data.displayName = user.displayName;
      socket.data.campaignId = null;
      socket.data.role = null;
      next();
    } catch (err) {
      app.log.error({ err }, 'falha na autenticação do socket');
      next(new Error('internal'));
    }
  });

  const kit = {
    ctx,
    io,
    log: app.log,
    ops: new Map(),
    events: new EventBus(ctx.redis, ctx.config.NODE_ENV, app.log),
  } as Omit<Kit, 'modules'> as Kit;
  kit.modules = new ModuleRuntime(kit);
  const stopAutomations = startAutomations(kit);
  ctx.packages.onReload = () => {
    kit.modules.invalidateAll();
    io.emit('packages:changed', {});
  };

  // Mudanças feitas por HTTP (papéis, remoção, arquivamento) refletem na hora
  // em quem está conectado: sem isso, um mestre rebaixado continuaria na sala
  // do mestre recebendo tokens ocultos.
  ctx.realtime = {
    async membershipChanged(campaignId, userId) {
      const role = await getRole(ctx.db, campaignId, userId);
      const sockets = await io.in(rooms.user(userId)).fetchSockets();
      for (const s of sockets) {
        if (s.data.campaignId !== campaignId) continue;
        if (role === 'gm') s.join(rooms.gm(campaignId));
        else s.leave(rooms.gm(campaignId));
        if (!role) {
          s.leave(rooms.campaign(campaignId));
          s.emit('member:removed', { campaignId });
        }
      }
      io.to(rooms.campaign(campaignId)).emit('member:updated', {
        members: await presenceList(kit, campaignId),
      });
      // O papel decide as fontes de visão (observador vê pelo grupo).
      const campaign = await ctx.db.query.campaigns.findFirst({
        where: eq(campaigns.id, campaignId),
      });
      if (campaign) await emitSceneVisibility(kit, campaign, campaign.activeSceneId);
    },
    async systemChanged(campaignId) {
      const campaign = await ctx.db.query.campaigns.findFirst({
        where: eq(campaigns.id, campaignId),
      });
      if (campaign) await emitSystemUpdated(kit, campaign);
    },
    dispatch: (op, payload, who) => dispatch(kit, op, payload, who),
    campaignChanged(c) {
      io.to(rooms.campaign(c.id)).emit('campaign:updated', {
        name: c.name,
        status: c.status,
        activeSceneId: c.activeSceneId,
      });
    },
  };
  const registerAll = (socket: IoSocket) => {
    registerCampaignHandlers(kit, socket);
    registerSceneHandlers(kit, socket);
    registerTokenHandlers(kit, socket);
    registerGeometryHandlers(kit, socket);
    registerActorHandlers(kit, socket);
    registerActionHandlers(kit, socket);
    registerCombatHandlers(kit, socket);
    registerInventoryHandlers(kit, socket);
    registerCompendiumHandlers(kit, socket);
    registerJournalHandlers(kit, socket);
    registerChatHandlers(kit, socket);
    registerModuleHandlers(kit, socket);
    registerMacroHandlers(kit, socket);
  };
  // Registra as operações uma vez na subida, para `dispatch()` funcionar
  // mesmo sem nenhuma conexão neste processo (API HTTP, módulos).
  registerAll(operationRecorder());
  io.on('connection', (socket) => {
    void socket.join(rooms.user(socket.data.userId));
    registerAll(socket);
  });

  const stopSweeper = startEffectSweeper(kit);
  app.addHook('onClose', async () => {
    stopSweeper();
    stopAutomations();
    ctx.packages.onReload = null;
    kit.modules.stop();
    await new Promise<void>((resolve) => io.close(() => resolve()));
    pub.disconnect();
    sub.disconnect();
  });

  return io;
}

/** Socket de mentira que só deixa `handle()` registrar as operações em `kit.ops`. */
function operationRecorder(): IoSocket {
  return {
    on: () => undefined,
    data: { userId: 0, displayName: '', campaignId: null, role: null },
  } as unknown as IoSocket;
}
