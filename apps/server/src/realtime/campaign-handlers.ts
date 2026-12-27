import { and, asc, desc, eq, lt } from 'drizzle-orm';
import {
  ChatHistorySchema,
  JoinCampaignSchema,
  SetSeatSchema,
  messageAccess,
  type ChatMessageDto,
  type JoinResultDto,
  type PresenceMemberDto,
  type Viewer,
} from '@vttrpg/shared';
import { campaignMembers, chatMessages, scenes, users } from '../db/schema.js';
import { badRequest, forbidden, notFound } from '../http/errors.js';
import { actorLevel, loadSheetContext } from '../services/actors.js';
import { emitMembers } from './emit.js';
import { listMembers } from '../http/campaign-routes.js';
import { requireMember } from '../services/membership.js';
import { loadSeats } from '../services/theater.js';
import { toMessageDto, toSceneSummary } from '../services/dto.js';
import type { Database } from '../db/client.js';
import { handle, type Kit } from './kit.js';
import { listActors } from './actor-handlers.js';
import { loadCampaignSystem, systemFor } from '../services/systems.js';
import { rooms, type IoServer, type IoSocket } from './types.js';

export async function onlineUserIds(io: IoServer, campaignId: number): Promise<Set<number>> {
  const sockets = await io.in(rooms.campaign(campaignId)).fetchSockets();
  return new Set(sockets.map((s) => s.data.userId));
}

export async function presenceList(kit: Kit, campaignId: number): Promise<PresenceMemberDto[]> {
  const [members, online, seats] = await Promise.all([
    listMembers(kit.ctx, campaignId),
    onlineUserIds(kit.io, campaignId),
    loadSeats(kit.ctx.db, campaignId),
  ]);
  return members.map((m) => ({
    ...m,
    online: online.has(m.userId),
    seat: seats.get(m.userId) ?? null,
  }));
}

/** Últimas mensagens já filtradas e ocultadas para o espectador (RN-055). */
export async function chatHistory(
  db: Database,
  campaignId: number,
  viewer: Viewer,
  limit: number,
  beforeId?: number,
): Promise<ChatMessageDto[]> {
  const out: ChatMessageDto[] = [];
  let cursor = beforeId;
  // Varre em páginas até juntar `limit` mensagens visíveis (ou acabar o histórico).
  for (let page = 0; page < 10 && out.length < limit; page++) {
    const rows = await db
      .select({ m: chatMessages, authorName: users.displayName })
      .from(chatMessages)
      .innerJoin(users, eq(users.id, chatMessages.authorId))
      .where(
        and(
          eq(chatMessages.campaignId, campaignId),
          cursor ? lt(chatMessages.id, cursor) : undefined,
        ),
      )
      .orderBy(desc(chatMessages.id))
      .limit(limit * 2);
    if (rows.length === 0) break;
    for (const { m, authorName } of rows) {
      const access = messageAccess(m, viewer);
      if (access !== 'none' && out.length < limit) out.push(toMessageDto(m, authorName, access));
    }
    cursor = rows[rows.length - 1]!.m.id;
  }
  return out.reverse();
}

export function registerCampaignHandlers(kit: Kit, socket: IoSocket): void {
  const { ctx, io } = kit;

  handle(
    kit,
    socket,
    'campaign:join',
    JoinCampaignSchema,
    { needsCampaign: false },
    async (input) => {
      const { campaign, role } = await requireMember(ctx.db, input.campaignId, socket.data.userId);

      const previous = socket.data.campaignId;
      if (previous && previous !== campaign.id) {
        await socket.leave(rooms.campaign(previous));
        await socket.leave(rooms.gm(previous));
        await announcePresence(kit, previous, socket.data.userId);
      }
      socket.data.campaignId = campaign.id;
      socket.data.role = role;
      await socket.join(rooms.campaign(campaign.id));
      if (role === 'gm') await socket.join(rooms.gm(campaign.id));
      else await socket.leave(rooms.gm(campaign.id));

      socket.to(rooms.campaign(campaign.id)).emit('member:presence', {
        userId: socket.data.userId,
        online: true,
      });

      const viewer = { userId: socket.data.userId, role };
      const sceneRows =
        role === 'gm'
          ? await ctx.db
              .select()
              .from(scenes)
              .where(eq(scenes.campaignId, campaign.id))
              .orderBy(asc(scenes.sort), asc(scenes.id))
          : campaign.activeSceneId
            ? await ctx.db.select().from(scenes).where(eq(scenes.id, campaign.activeSceneId))
            : [];

      const result: JoinResultDto = {
        campaign: {
          id: campaign.id,
          name: campaign.name,
          status: campaign.status,
          activeSceneId: campaign.activeSceneId,
        },
        me: viewer,
        members: await presenceList(kit, campaign.id),
        scenes: sceneRows.map(toSceneSummary),
        chat: await chatHistory(ctx.db, campaign.id, viewer, 50),
        system: systemFor((await loadCampaignSystem(ctx, campaign)).state, viewer),
        actors: await listActors(kit, { userId: viewer.userId, campaign, role }),
      };
      return result;
    },
  );

  handle(
    kit,
    socket,
    'chat:history',
    ChatHistorySchema,
    { needsCampaign: true },
    async (input, s) =>
      chatHistory(
        ctx.db,
        s.campaign.id,
        { userId: s.userId, role: s.role },
        input.limit,
        input.beforeId,
      ),
  );

  // Com que personagem o jogador senta à mesa (modo teatro).
  handle(
    kit,
    socket,
    'member:seat',
    SetSeatSchema,
    { needsCampaign: true, write: true },
    async ({ userId = socket.data.userId, actorId }, s) => {
      if (userId !== s.userId && s.role !== 'gm') {
        throw forbidden('Só o mestre escolhe o personagem de outra pessoa');
      }
      const [member] = await ctx.db
        .select({ role: campaignMembers.role })
        .from(campaignMembers)
        .where(
          and(eq(campaignMembers.campaignId, s.campaign.id), eq(campaignMembers.userId, userId)),
        );
      if (member?.role !== 'player') throw badRequest('Só jogadores sentam à mesa');
      if (actorId !== null) {
        const sc = await loadSheetContext(ctx, s.campaign, [actorId]);
        if (!sc.actors.has(actorId)) throw notFound('Ator não encontrado');
        const level = actorLevel(sc, actorId, { userId, role: 'player' });
        if (s.role !== 'gm' && level !== 'owner') {
          throw forbidden('Você só senta com um personagem seu');
        }
      }
      await ctx.db
        .update(campaignMembers)
        .set({ seatActorId: actorId })
        .where(
          and(eq(campaignMembers.campaignId, s.campaign.id), eq(campaignMembers.userId, userId)),
        );
      await emitMembers(kit, s.campaign.id);
      return { userId, actorId };
    },
  );

  socket.on('disconnect', () => {
    const campaignId = socket.data.campaignId;
    if (campaignId) void announcePresence(kit, campaignId, socket.data.userId);
  });

  void io; // io usado via kit em outros handlers
}

/** Avisa se o usuário ficou offline (só quando não sobrou nenhuma aba dele aberta). */
async function announcePresence(kit: Kit, campaignId: number, userId: number): Promise<void> {
  const online = await onlineUserIds(kit.io, campaignId);
  if (!online.has(userId)) {
    kit.io.to(rooms.campaign(campaignId)).emit('member:presence', { userId, online: false });
  }
}
