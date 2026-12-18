import { and, eq } from 'drizzle-orm';
import type { CampaignRole } from '@vttrpg/shared';
import type { Database } from '../db/client.js';
import { campaignMembers, campaigns } from '../db/schema.js';
import { AppError, forbidden, notFound } from '../http/errors.js';

export type CampaignRow = typeof campaigns.$inferSelect;

export async function getRole(
  db: Database,
  campaignId: number,
  userId: number,
): Promise<CampaignRole | null> {
  const m = await db.query.campaignMembers.findFirst({
    where: and(eq(campaignMembers.campaignId, campaignId), eq(campaignMembers.userId, userId)),
  });
  return m?.role ?? null;
}

/**
 * Carrega a campanha garantindo que o usuário participa dela. Não membros
 * recebem 404 (não revelamos a existência da campanha).
 */
export async function requireMember(
  db: Database,
  campaignId: number,
  userId: number,
): Promise<{ campaign: CampaignRow; role: CampaignRole }> {
  const campaign = await db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) });
  const role = campaign ? await getRole(db, campaignId, userId) : null;
  if (!campaign || !role) throw notFound('Campanha não encontrada');
  return { campaign, role };
}

export async function requireGm(db: Database, campaignId: number, userId: number) {
  const r = await requireMember(db, campaignId, userId);
  if (r.role !== 'gm') throw forbidden('Apenas o mestre pode fazer isso');
  return r;
}

/** Campanhas arquivadas são somente leitura (RN-013). */
export function assertWritable(campaign: CampaignRow): void {
  if (campaign.status === 'archived') {
    throw new AppError(423, 'archived', 'Campanha arquivada: somente leitura');
  }
}
