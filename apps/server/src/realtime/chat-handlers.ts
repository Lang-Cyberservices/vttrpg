import { eq } from 'drizzle-orm';
import { DiceSyntaxError, roll } from '@vttrpg/dice';
import {
  PingSchema,
  RollSchema,
  RulerSchema,
  SendChatSchema,
  canSeeScene,
  userColor,
} from '@vttrpg/shared';
import { campaignMembers } from '../db/schema.js';
import { badRequest, notFound } from '../http/errors.js';
import { expandRefs } from './action-handlers.js';
import { publishMessage } from './chat-publish.js';
import { handle, sceneAudience, type Kit, type Session } from './kit.js';
import { loadScene } from './scene-handlers.js';
import type { IoSocket } from './types.js';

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

  const publish = (_s: Session, row: Parameters<typeof publishMessage>[1]) =>
    publishMessage(kit, row);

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
      const expression = await expandRefs(kit, s, input.expression, input);
      let result;
      try {
        result = roll(expression);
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
