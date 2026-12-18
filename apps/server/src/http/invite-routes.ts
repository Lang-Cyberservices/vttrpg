import { randomBytes } from 'node:crypto';
import { and, desc, eq, isNull, or, gt, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { CreateInviteSchema, Id, type InviteDto, type InvitePreviewDto } from '@vttrpg/shared';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { campaignInvites, campaignMembers, campaigns } from '../db/schema.js';
import { getRole, requireGm } from '../services/membership.js';
import { AppError, notFound, parse } from './errors.js';
import { requireUser } from './auth-hook.js';

type InviteRow = typeof campaignInvites.$inferSelect;

// Sem caracteres ambíguos (0/O, 1/I/L) para facilitar ditar o código.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function generateInviteCode(length = 10): string {
  const bytes = randomBytes(length);
  let out = '';
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}

const toDto = (i: InviteRow): InviteDto => ({
  id: i.id,
  code: i.code,
  role: i.role,
  maxUses: i.maxUses,
  uses: i.uses,
  expiresAt: i.expiresAt?.toISOString() ?? null,
  revokedAt: i.revokedAt?.toISOString() ?? null,
  createdAt: i.createdAt.toISOString(),
});

export function inviteProblem(
  invite: InviteRow,
  campaignStatus: string,
  now = new Date(),
): InvitePreviewDto['reason'] | undefined {
  if (invite.revokedAt) return 'revoked';
  if (invite.expiresAt && invite.expiresAt <= now) return 'expired';
  if (invite.maxUses !== null && invite.uses >= invite.maxUses) return 'exhausted';
  if (campaignStatus === 'locked') return 'locked';
  if (campaignStatus === 'archived') return 'archived';
  return undefined;
}

const Params = z.object({ id: Id });
const InviteParams = z.object({ id: Id, inviteId: Id });
const CodeParams = z.object({ code: z.string().trim().toUpperCase().min(4).max(32) });

export function registerInviteRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/campaigns/:id/invites', async (req) => {
    const userId = requireUser(req);
    const { id } = parse(Params, req.params);
    await requireGm(ctx.db, id, userId);
    const rows = await ctx.db
      .select()
      .from(campaignInvites)
      .where(eq(campaignInvites.campaignId, id))
      .orderBy(desc(campaignInvites.id));
    return { invites: rows.map(toDto) };
  });

  app.post('/campaigns/:id/invites', async (req, reply) => {
    const userId = requireUser(req);
    const { id } = parse(Params, req.params);
    const input = parse(CreateInviteSchema, req.body ?? {});
    await requireGm(ctx.db, id, userId);
    const code = generateInviteCode();
    const [res] = await ctx.db.insert(campaignInvites).values({
      campaignId: id,
      code,
      role: input.role,
      maxUses: input.maxUses,
      expiresAt: input.expiresInHours
        ? new Date(Date.now() + input.expiresInHours * 3600_000)
        : null,
      createdBy: userId,
    });
    const invite = (await ctx.db.query.campaignInvites.findFirst({
      where: eq(campaignInvites.id, res.insertId),
    }))!;
    reply.code(201);
    return { invite: toDto(invite) };
  });

  app.delete('/campaigns/:id/invites/:inviteId', async (req) => {
    const userId = requireUser(req);
    const { id, inviteId } = parse(InviteParams, req.params);
    await requireGm(ctx.db, id, userId);
    await ctx.db
      .update(campaignInvites)
      .set({ revokedAt: new Date() })
      .where(and(eq(campaignInvites.id, inviteId), eq(campaignInvites.campaignId, id)));
    return { ok: true };
  });

  // Prévia do convite: qualquer usuário logado com o código
  app.get('/invites/:code', async (req) => {
    const userId = requireUser(req);
    const { code } = parse(CodeParams, req.params);
    const found = await loadInvite(ctx, code);
    const reason = inviteProblem(found.invite, found.campaign.status);
    const preview: InvitePreviewDto = {
      code: found.invite.code,
      campaignId: found.campaign.id,
      campaignName: found.campaign.name,
      role: found.invite.role,
      valid: !reason,
      alreadyMember: (await getRole(ctx.db, found.campaign.id, userId)) !== null,
      ...(reason ? { reason } : {}),
    };
    return { invite: preview };
  });

  app.post('/invites/:code/accept', async (req) => {
    const userId = requireUser(req);
    const { code } = parse(CodeParams, req.params);
    const { campaign } = await loadInvite(ctx, code);

    const role = await getRole(ctx.db, campaign.id, userId);
    if (role) return { campaignId: campaign.id, role };

    const now = new Date();
    await ctx.db.transaction(async (tx) => {
      // Consome um uso de forma atômica: só incrementa se ainda for válido.
      const [res] = await tx
        .update(campaignInvites)
        .set({ uses: sql`${campaignInvites.uses} + 1` })
        .where(
          and(
            eq(campaignInvites.code, code.toUpperCase()),
            isNull(campaignInvites.revokedAt),
            or(isNull(campaignInvites.expiresAt), gt(campaignInvites.expiresAt, now)),
            or(
              isNull(campaignInvites.maxUses),
              sql`${campaignInvites.uses} < ${campaignInvites.maxUses}`,
            ),
          ),
        );
      const fresh = await tx.query.campaigns.findFirst({ where: eq(campaigns.id, campaign.id) });
      if (res.affectedRows === 0 || !fresh || fresh.status !== 'active') {
        const inv = (await tx.query.campaignInvites.findFirst({
          where: eq(campaignInvites.code, code.toUpperCase()),
        }))!;
        const reason = inviteProblem(inv, fresh?.status ?? 'archived', now) ?? 'exhausted';
        throw new AppError(410, `invite_${reason}`, 'Convite inválido', { reason });
      }
      const invite = (await tx.query.campaignInvites.findFirst({
        where: eq(campaignInvites.code, code.toUpperCase()),
      }))!;
      await tx
        .insert(campaignMembers)
        .values({ campaignId: campaign.id, userId, role: invite.role });
    });
    const newRole = await getRole(ctx.db, campaign.id, userId);
    await ctx.realtime?.membershipChanged(campaign.id, userId);
    return { campaignId: campaign.id, role: newRole };
  });
}

async function loadInvite(ctx: AppContext, code: string) {
  const invite = await ctx.db.query.campaignInvites.findFirst({
    where: eq(campaignInvites.code, code.toUpperCase()),
  });
  if (!invite) throw notFound('Convite não encontrado');
  const campaign = (await ctx.db.query.campaigns.findFirst({
    where: eq(campaigns.id, invite.campaignId),
  }))!;
  return { invite, campaign };
}
