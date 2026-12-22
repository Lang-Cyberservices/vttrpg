import { eq } from 'drizzle-orm';
import { diceOf, messageAccess, type ChatMessageDto } from '@vttrpg/shared';
import { campaignMembers, chatMessages, users } from '../db/schema.js';
import { toMessageDto, type MessageRow } from '../services/dto.js';
import type { Kit } from './kit.js';
import { rooms } from './types.js';

/**
 * Grava e entrega a mensagem a cada participante conforme a visibilidade
 * (RN-055). Cada pessoa recebe na sua sala pessoal só o que pode ver.
 * Devolve a versão do autor.
 */
export async function publishMessage(
  kit: Kit,
  row: Omit<MessageRow, 'id' | 'createdAt'>,
): Promise<ChatMessageDto> {
  const { db } = kit.ctx;
  const [res] = await db.insert(chatMessages).values(row);
  const msg = (await db.query.chatMessages.findFirst({
    where: eq(chatMessages.id, res.insertId),
  }))!;
  const members = await db
    .select({ userId: campaignMembers.userId, role: campaignMembers.role })
    .from(campaignMembers)
    .where(eq(campaignMembers.campaignId, row.campaignId));
  const author = (await db.query.users.findFirst({ where: eq(users.id, row.authorId) }))!;

  let mine: ChatMessageDto | null = null;
  for (const member of members) {
    const access = messageAccess(msg, member);
    if (access === 'none') continue;
    const dto = toMessageDto(msg, author.displayName, access);
    if (member.userId === row.authorId) mine = dto;
    kit.io.to(rooms.user(member.userId)).emit('chat:message', { message: dto });
  }
  emitMessageEvent(kit, msg, author.displayName);
  return mine!;
}

/** `chat.message` ou `roll.made` para módulos e API, com o público da mensagem. */
function emitMessageEvent(kit: Kit, msg: MessageRow, authorName: string): void {
  const audience = {
    kind: 'message' as const,
    authorId: msg.authorId,
    visibility: msg.visibility,
    recipients: msg.recipients,
  };
  if (msg.kind === 'roll' && msg.roll) {
    kit.events.emit(
      msg.campaignId,
      'roll.made',
      {
        messageId: msg.id,
        authorId: msg.authorId,
        authorName,
        label: msg.text,
        expression: msg.roll.expression,
        total: msg.roll.total,
        dice: diceOf(msg.roll),
        visibility: msg.visibility,
      },
      audience,
    );
  } else {
    kit.events.emit(
      msg.campaignId,
      'chat.message',
      {
        messageId: msg.id,
        authorId: msg.authorId,
        authorName,
        text: msg.text ?? '',
        visibility: msg.visibility,
      },
      audience,
    );
  }
}

/** Cada dado rolado (descartados incluídos), na ordem. */
