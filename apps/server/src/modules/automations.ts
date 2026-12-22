/**
 * Automações dos sistemas (RN-104): ouvem os eventos de combate e rodam a
 * ação declarada na ficha do sujeito, com a autoridade do mestre (o dono da
 * campanha, se ainda for mestre; senão outro mestre). Uma automação nunca
 * dispara outra, e falhas só vão para o log.
 */
import { evaluateFormula } from '@vttrpg/formula';
import { eq } from 'drizzle-orm';
import { campaignMembers, campaigns } from '../db/schema.js';
import { executeAction } from '../realtime/action-handlers.js';
import { loadCombatState } from '../realtime/combat-handlers.js';
import type { Kit, Session } from '../realtime/kit.js';
import { loadSheetTarget, viewFor } from '../realtime/sheet-target.js';
import { getRole } from '../services/membership.js';
import { assertSystemWritable, loadCampaignSystem } from '../services/systems.js';
import { MAX_EVENT_DEPTH, eventOrigin, type BusEvent } from './events.js';

export function startAutomations(kit: Kit): () => void {
  return kit.events.on(async (event) => {
    if (event.fromAutomation || event.depth >= MAX_EVENT_DEPTH) return;
    if (event.name !== 'combat.turn' && event.name !== 'combat.started') return;
    await runAutomations(kit, event);
  });
}

async function gmSession(kit: Kit, campaignId: number): Promise<Session | null> {
  const campaign = await kit.ctx.db.query.campaigns.findFirst({
    where: eq(campaigns.id, campaignId),
  });
  if (!campaign || campaign.status === 'archived') return null;
  let userId: number | null =
    (await getRole(kit.ctx.db, campaignId, campaign.ownerId)) === 'gm' ? campaign.ownerId : null;
  if (!userId) {
    const members = await kit.ctx.db
      .select()
      .from(campaignMembers)
      .where(eq(campaignMembers.campaignId, campaignId));
    userId = members.find((m) => m.role === 'gm')?.userId ?? null;
  }
  return userId ? { userId, campaign, role: 'gm' } : null;
}

async function runAutomations(kit: Kit, event: BusEvent): Promise<void> {
  const s = await gmSession(kit, event.campaignId);
  if (!s) return;
  const system = await loadCampaignSystem(kit.ctx, s.campaign);
  const list = (system.manifest?.automations ?? []).filter((a) => a.on === event.name);
  if (!list.length) return;
  try {
    assertSystemWritable(system);
  } catch {
    return;
  }

  // Sujeitos ocultos (combatente oculto, camada do mestre, cena inativa) só
  // rolam para o mestre, para a automação não revelar quem está lá.
  const subjects: { tokenId: number; hidden: boolean }[] = [];
  if (event.name === 'combat.turn') {
    const data = event.data as BusEvent<'combat.turn'>['data'];
    if (data.tokenId)
      subjects.push({ tokenId: data.tokenId, hidden: event.audience.kind !== 'all' });
  } else {
    const data = event.data as BusEvent<'combat.started'>['data'];
    const state = await loadCombatState(kit.ctx.db, { combatId: data.combatId });
    for (const c of state?.combatants ?? []) {
      if (c.defeated) continue;
      const hidden =
        c.hidden ||
        state!.tokens.get(c.tokenId)?.layer === 'gm' ||
        s.campaign.activeSceneId !== data.sceneId;
      subjects.push({ tokenId: c.tokenId, hidden });
    }
  }

  for (const { tokenId, hidden } of subjects) {
    for (const au of list) {
      try {
        const target = await loadSheetTarget(kit, s, { tokenId });
        if (au.actorTypes && !au.actorTypes.includes(target.actor.type)) continue;
        const action = system.manifest!.actions.find((a) => a.id === au.action);
        if (!action) continue;
        if (au.if) {
          const values = viewFor(target, s).values;
          const ok = evaluateFormula(au.if, (p) => {
            const v = values[p];
            return typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'number' ? v : 0;
          });
          if (!ok) continue;
        }
        await eventOrigin.run({ depth: event.depth + 1, automation: true }, () =>
          executeAction(kit, s, target, action, {
            locale: 'pt-BR',
            visibility: hidden ? 'gm' : au.visibility,
          }),
        );
      } catch (err) {
        kit.log.warn({ err, automation: au.action, tokenId }, 'automação do sistema falhou');
      }
    }
  }
}
