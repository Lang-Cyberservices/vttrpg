import { fileURLToPath, pathToFileURL } from 'node:url';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import mysql from 'mysql2/promise';

export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

/** Aplica as migrações pendentes. Usa uma conexão única, como recomenda o Drizzle para DDL. */
export async function runMigrations(url: string): Promise<void> {
  const connection = await mysql.createConnection({ uri: url, multipleStatements: true });
  try {
    await migrate(drizzle({ client: connection }), { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await connection.end();
  }
}

// Execução direta: npm run db:migrate
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Só precisa do banco: não exige o resto da configuração do servidor.
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('Defina DATABASE_URL para aplicar as migrações.');
    process.exit(1);
  }
  const safeUrl = url.replace(/\/\/([^:]+):[^@]+@/, '//$1:***@');
  console.log(`Aplicando migrações em ${safeUrl}...`);
  await runMigrations(url);
  console.log('Migrações aplicadas.');
}
