/**
 * Dados de exemplo para desenvolvimento. Idempotente.
 * A senha é um placeholder: o login de verdade chega no M1 (argon2).
 */
import { eq } from 'drizzle-orm';
import { loadConfig } from '../config.js';
import { createDb } from './client.js';
import { campaignMembers, campaigns, users } from './schema.js';
import { createTheaterScene } from '../services/theater.js';

const config = loadConfig();
const { db, close } = createDb(config.DATABASE_URL);

try {
  const gmEmail = 'mestre@vttrpg.local';
  let gm = await db.query.users.findFirst({ where: eq(users.email, gmEmail) });
  if (!gm) {
    await db.insert(users).values({
      email: gmEmail,
      displayName: 'Mestre de Exemplo',
      passwordHash: '!seed-sem-login',
    });
    gm = await db.query.users.findFirst({ where: eq(users.email, gmEmail) });
  }

  const existing = await db.query.campaigns.findFirst({ where: eq(campaigns.ownerId, gm!.id) });
  if (!existing) {
    const [res] = await db.insert(campaigns).values({
      name: 'Campanha de Exemplo',
      description: 'Criada pelo seed de desenvolvimento.',
      ownerId: gm!.id,
    });
    await db.insert(campaignMembers).values({
      campaignId: res.insertId,
      userId: gm!.id,
      role: 'gm',
    });
    const sceneId = await createTheaterScene(db, res.insertId, 'Mesa');
    await db
      .update(campaigns)
      .set({ activeSceneId: sceneId })
      .where(eq(campaigns.id, res.insertId));
  }
  console.log('Seed aplicado.');
} finally {
  await close();
}
