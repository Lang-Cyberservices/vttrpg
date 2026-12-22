import { drizzle, type MySql2Database } from 'drizzle-orm/mysql2';
import mysql from 'mysql2/promise';
import * as schema from './schema.js';

export type Database = MySql2Database<typeof schema>;

export interface DbHandle {
  db: Database;
  pool: mysql.Pool;
  close: () => Promise<void>;
}

export function createDb(url: string): DbHandle {
  const pool = mysql.createPool({ uri: url, connectionLimit: 10, timezone: 'Z' });
  // Datas em UTC também do lado do banco (CURRENT_TIMESTAMP dos defaults), sem depender do
  // fuso global do servidor, que pode ser compartilhado com outros schemas. O comando entra
  // na fila da conexão antes de qualquer consulta do app.
  pool.on('connection', (conn) => {
    conn.query("SET time_zone = '+00:00'");
  });
  // 'planetscale': as relational queries com `with` não usam JOIN LATERAL, que o MariaDB não tem.
  const db = drizzle({ client: pool, schema, mode: 'planetscale' });
  return { db, pool, close: () => pool.end() };
}
