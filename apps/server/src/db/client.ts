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
  const db = drizzle({ client: pool, schema, mode: 'default' });
  return { db, pool, close: () => pool.end() };
}
