/**
 * Efeitos em tempo real (segundos) acabam sozinhos: um varredor apaga os
 * vencidos e avisa quem vê o ator. O DELETE confere `expires_at` de novo,
 * então vários processos podem varrer ao mesmo tempo sem avisar duas vezes.
 */
import { and, eq, lte } from 'drizzle-orm';
import { campaigns, effects } from '../db/schema.js';
import { emitEffectActors } from './combat-handlers.js';
import type { Kit } from './kit.js';

export async function sweepExpiredEffects(kit: Kit): Promise<number> {
  const { db } = kit.ctx;
  const now = new Date();
  const due = await db
    .select({ id: effects.id, campaignId: effects.campaignId, actorId: effects.actorId })
    .from(effects)
    .where(lte(effects.expiresAt, now))
    .limit(200);
  const byCampaign = new Map<number, Set<number>>();
  for (const e of due) {
    const [res] = await db
      .delete(effects)
      .where(and(eq(effects.id, e.id), lte(effects.expiresAt, now)));
    if (res.affectedRows === 0) continue;
    const set = byCampaign.get(e.campaignId) ?? new Set<number>();
    set.add(e.actorId);
    byCampaign.set(e.campaignId, set);
  }
  for (const [campaignId, actorIds] of byCampaign) {
    const campaign = await db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) });
    if (campaign) await emitEffectActors(kit, campaign, actorIds);
  }
  return due.length;
}

/** Roda na subida e depois a cada intervalo; devolve a função que para. */
export function startEffectSweeper(kit: Kit): () => void {
  const every = kit.ctx.config.NODE_ENV === 'test' ? 500 : 5_000;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await sweepExpiredEffects(kit);
    } catch (err) {
      kit.log.error({ err }, 'falha ao varrer efeitos vencidos');
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), every);
  timer.unref();
  return () => clearInterval(timer);
}
