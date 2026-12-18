import { eq } from 'drizzle-orm';
import { DiceSyntaxError, roll } from '@vttrpg/dice';
import {
  PingSchema,
  RollSchema,
  RulerSchema,
  SendChatSchema,
  canSeeScene,
  messageAccess,
  userColor,
  type ChatMessageDto,
} from '@vttrpg/shared';
import { campaignMembers, chatMessages, users } from '../db/schema.js';
import { badRequest, notFound } from '../http/errors.js';
import { toMessageDto, type MessageRow } from '../services/dto.js';
import { handle, sceneAudience, type Kit, type Session } from './kit.js';
import { loadScene } from './scene-handlers.js';
import { rooms, type IoSocket } from './types.js';

export function registerChatHandlers(kit: Kit, socket: IoSocket): void {
  const { ctx, io } = kit;

  async function validRecipients(s: Session, recipients: number[]): Promise<number[]> {
    const members = await ctx.db
      .select({ userId: campaignMembers.userId })
      .from(campaignMembers)
      .where(eq(campaignMembers.campaignId, s.campaign.id));
    const ids = new Set(members.map((m) => m.userId));
    const unique = [...new Set(recipients)].filter((id) => id !== s.userId);
    if (!unique.every((id) => ids.has(id))) throw badRequest('Destinatário fora da campanha');
    return unique;
  }

  /**
   * Grava e entrega a mensagem a cada participante conforme a visibilidade
   * (RN-055). Cada pessoa recebe na sua sala pessoal só o que pode ver.
   */
  async function publish(s: Session, row: Omit<MessageRow, 'id' | 'createdAt'>) {
    const [res] = await ctx.db.insert(chatMessages).values(row);
    const msg = (await ctx.db.query.chatMessages.findFirst({
      where: eq(chatMessages.id, res.insertId),
    }))!;
    const members = await ctx.db
      .select({ userId: campaignMembers.userId, role: campaignMembers.role })
      .from(campaignMembers)
      .where(eq(campaignMembers.campaignId, s.campaign.id));
    const author = (await ctx.db.query.users.findFirst({ where: eq(users.id, s.userId) }))!;

    let mine: ChatMessageDto | null = null;
    for (const member of members) {
      const access = messageAccess(msg, member);
      if (access === 'none') continue;
      const dto = toMessageDto(msg, author.displayName, access);
      if (member.userId === s.userId) mine = dto;
      io.to(rooms.user(member.userId)).emit('chat:message', { message: dto });
    }
    return mine!;
  }

  handle(
    kit,
    socket,
    'chat:send',
    SendChatSchema,
    { needsCampaign: true, write: true },
    async (input, s) => {
      const recipients =
        input.visibility === 'whisper' ? await validRecipients(s, input.recipients) : [];
      if (input.visibility === 'whisper' && recipients.length === 0) {
        throw badRequest('Escolha ao menos um destinatário');
      }
      return publish(s, {
        campaignId: s.campaign.id,
        authorId: s.userId,
        kind: 'text',
        text: input.text,
        roll: null,
        visibility: input.visibility,
        recipients,
      });
    },
  );

  // Rolagem oficial: o resultado é calculado aqui, nunca no cliente (RN-056).
  handle(
    kit,
    socket,
    'roll',
    RollSchema,
    { needsCampaign: true, write: true },
    async (input, s) => {
      let result;
      try {
        result = roll(input.expression);
      } catch (err) {
        if (err instanceof DiceSyntaxError || err instanceof RangeError) {
          throw badRequest(err.message);
        }
        throw err;
      }
      // Observadores podem rolar? Sim, mas só para si (não interferem no jogo).
      const visibility =
        s.role === 'observer' && input.visibility === 'public' ? 'gm' : input.visibility;
      const recipients = visibility === 'whisper' ? await validRecipients(s, input.recipients) : [];
      if (visibility === 'whisper' && recipients.length === 0) {
        throw badRequest('Escolha ao menos um destinatário');
      }
      return publish(s, {
        campaignId: s.campaign.id,
        authorId: s.userId,
        kind: 'roll',
        text: input.label ?? null,
        roll: result,
        visibility,
        recipients,
      });
    },
  );

  // ---------- Efêmeros: não são gravados ----------

  async function assertSceneVisible(s: Session, sceneId: number) {
    if (!canSeeScene(sceneId, s.campaign.activeSceneId, { userId: s.userId, role: s.role })) {
      throw notFound('Cena não encontrada');
    }
    await loadScene(kit, s.campaign.id, sceneId);
  }

  handle(kit, socket, 'ping', PingSchema, { needsCampaign: true }, async (input, s) => {
    await assertSceneVisible(s, input.sceneId);
    io.to(sceneAudience(s.campaign, input.sceneId)).emit('ping', {
      ...input,
      userId: s.userId,
      color: userColor(s.userId),
    });
    return { ok: true };
  });

  handle(kit, socket, 'ruler', RulerSchema, { needsCampaign: true }, async (input, s) => {
    await assertSceneVisible(s, input.sceneId);
    socket.to(sceneAudience(s.campaign, input.sceneId)).emit('ruler', {
      sceneId: input.sceneId,
      userId: s.userId,
      points: input.points,
    });
    return { ok: true };
  });
}
