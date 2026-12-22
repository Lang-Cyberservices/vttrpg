/**
 * Marca (ou desmarca, com --remove) uma conta como administradora da
 * instância: quem instala sistemas, módulos e pacotes (M8).
 *   npm run admin -w @vttrpg/server -- pessoa@exemplo.com [--remove]
 */
import { eq } from 'drizzle-orm';
import { loadConfig } from '../config.js';
import { createDb } from './client.js';
import { users } from './schema.js';

const args = process.argv.slice(2);
const email = args
  .find((a) => !a.startsWith('--'))
  ?.trim()
  .toLowerCase();
const remove = args.includes('--remove');
if (!email) {
  console.error('Uso: npm run admin -w @vttrpg/server -- <email> [--remove]');
  process.exit(2);
}

const { db, close } = createDb(loadConfig().DATABASE_URL);
try {
  const [user] = await db
    .select({ id: users.id, name: users.displayName })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (!user) {
    console.error(`Nenhuma conta com o e-mail ${email}. Crie a conta antes.`);
    process.exitCode = 1;
  } else {
    await db.update(users).set({ isAdmin: !remove }).where(eq(users.id, user.id));
    console.log(`${user.name}: ${remove ? 'não é mais' : 'agora é'} administrador(a).`);
  }
} finally {
  await close();
}
