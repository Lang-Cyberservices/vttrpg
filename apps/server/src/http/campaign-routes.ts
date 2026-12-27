import { and, asc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  CreateCampaignSchema,
  Id,
  UpdateCampaignSchema,
  UpdateMemberSchema,
  type CampaignDetailDto,
  type CampaignSummaryDto,
  type MemberDto,
} from '@vttrpg/shared';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { campaignMembers, campaigns, users } from '../db/schema.js';
import { requireGm, requireMember, type CampaignRow } from '../services/membership.js';
import { createTheaterScene } from '../services/theater.js';
import { badRequest, conflict, parse } from './errors.js';
import { requireUser } from './auth-hook.js';

const Params = z.object({ id: Id });
const MemberParams = z.object({ id: Id, userId: Id });

export function toSummary(
  c: CampaignRow,
  myRole: CampaignSummaryDto['myRole'],
): CampaignSummaryDto {
  return {
    id: c.id,
    name: c.name,
    description: c.description,
    status: c.status,
    systemId: c.systemId,
    systemVersion: c.systemVersion,
    ownerId: c.ownerId,
    myRole,
    version: c.version,
  };
}

export async function listMembers(ctx: AppContext, campaignId: number): Promise<MemberDto[]> {
  return ctx.db
    .select({
      userId: campaignMembers.userId,
      displayName: users.displayName,
      role: campaignMembers.role,
    })
    .from(campaignMembers)
    .innerJoin(users, eq(users.id, campaignMembers.userId))
    .where(eq(campaignMembers.campaignId, campaignId))
    .orderBy(asc(campaignMembers.joinedAt));
}

export function registerCampaignRoutes(app: FastifyInstance, ctx: AppContext): void {
  const detail = async (c: CampaignRow, role: CampaignSummaryDto['myRole']) =>
    ({
      ...toSummary(c, role),
      members: await listMembers(ctx, c.id),
      activeSceneId: c.activeSceneId,
    }) satisfies CampaignDetailDto;

  // Minhas campanhas (RN-010)
  app.get('/campaigns', async (req) => {
    const userId = requireUser(req);
    const rows = await ctx.db
      .select({ campaign: campaigns, role: campaignMembers.role })
      .from(campaignMembers)
      .innerJoin(campaigns, eq(campaigns.id, campaignMembers.campaignId))
      .where(eq(campaignMembers.userId, userId))
      .orderBy(asc(campaigns.name));
    return { campaigns: rows.map((r) => toSummary(r.campaign, r.role)) };
  });

  app.post('/campaigns', async (req, reply) => {
    const userId = requireUser(req);
    const input = parse(CreateCampaignSchema, req.body);
    const manifest = ctx.systems.usable(input.systemId);
    if (!manifest) throw badRequest('Sistema indisponível nesta instalação', { field: 'systemId' });
    const id = await ctx.db.transaction(async (tx) => {
      const [res] = await tx.insert(campaigns).values({
        name: input.name,
        description: input.description ?? null,
        ownerId: userId,
        systemId: manifest.id,
        systemVersion: manifest.version,
      });
      await tx.insert(campaignMembers).values({ campaignId: res.insertId, userId, role: 'gm' });
      // A mesa (modo teatro) é a tela inicial: o grupo senta e joga sem preparar nada.
      if (input.theater) {
        const sceneId = await createTheaterScene(tx, res.insertId, 'Mesa');
        await tx
          .update(campaigns)
          .set({ activeSceneId: sceneId })
          .where(eq(campaigns.id, res.insertId));
      }
      return res.insertId;
    });
    const campaign = (await ctx.db.query.campaigns.findFirst({ where: eq(campaigns.id, id) }))!;
    reply.code(201);
    return { campaign: await detail(campaign, 'gm') };
  });

  app.get('/campaigns/:id', async (req) => {
    const userId = requireUser(req);
    const { id } = parse(Params, req.params);
    const { campaign, role } = await requireMember(ctx.db, id, userId);
    return { campaign: await detail(campaign, role) };
  });

  // Editar nome/descrição/estado com escrita otimista (RN-013, RNF-005)
  app.patch('/campaigns/:id', async (req) => {
    const userId = requireUser(req);
    const { id } = parse(Params, req.params);
    const input = parse(UpdateCampaignSchema, req.body);
    await requireGm(ctx.db, id, userId);

    const { version, ...patch } = input;
    const [res] = await ctx.db
      .update(campaigns)
      .set({ ...patch, version: sql`${campaigns.version} + 1` })
      .where(and(eq(campaigns.id, id), eq(campaigns.version, version)));
    const campaign = (await ctx.db.query.campaigns.findFirst({ where: eq(campaigns.id, id) }))!;
    if (res.affectedRows === 0) {
      throw conflict('A campanha foi alterada por outra pessoa', {
        current: await detail(campaign, 'gm'),
      });
    }
    ctx.realtime?.campaignChanged(campaign);
    return { campaign: await detail(campaign, 'gm') };
  });

  // Alterar papel de um participante (RN-001/RN-002)
  app.patch('/campaigns/:id/members/:userId', async (req) => {
    const me = requireUser(req);
    const { id, userId } = parse(MemberParams, req.params);
    const { role } = parse(UpdateMemberSchema, req.body);
    const { campaign } = await requireGm(ctx.db, id, me);
    if (userId === campaign.ownerId && role !== 'gm') {
      throw badRequest('O dono da campanha é sempre mestre');
    }
    const [res] = await ctx.db
      .update(campaignMembers)
      .set({ role })
      .where(and(eq(campaignMembers.campaignId, id), eq(campaignMembers.userId, userId)));
    if (res.affectedRows === 0) throw badRequest('Usuário não participa da campanha');
    await ctx.realtime?.membershipChanged(id, userId);
    return { members: await listMembers(ctx, id) };
  });

  // Remover participante (mestre) ou sair da campanha (o próprio usuário)
  app.delete('/campaigns/:id/members/:userId', async (req) => {
    const me = requireUser(req);
    const { id, userId } = parse(MemberParams, req.params);
    const { campaign } =
      me === userId ? await requireMember(ctx.db, id, me) : await requireGm(ctx.db, id, me);
    if (userId === campaign.ownerId) throw badRequest('O dono não pode sair da própria campanha');
    await ctx.db
      .delete(campaignMembers)
      .where(and(eq(campaignMembers.campaignId, id), eq(campaignMembers.userId, userId)));
    await ctx.realtime?.membershipChanged(id, userId);
    return { members: await listMembers(ctx, id) };
  });
}
